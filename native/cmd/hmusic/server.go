package main

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
	"tinglan/native/internal/audio"
	"tinglan/native/internal/music"
)

//go:embed all:web
var embeddedWebFS embed.FS

func (e *Engine) subscribe() chan []byte {
	ch := make(chan []byte, 32)
	e.subMu.Lock()
	e.subscribers[ch] = struct{}{}
	e.subMu.Unlock()
	return ch
}

func (e *Engine) unsubscribe(ch chan []byte) {
	e.subMu.Lock()
	if _, ok := e.subscribers[ch]; ok {
		delete(e.subscribers, ch)
		close(ch)
	}
	e.subMu.Unlock()
}

func (e *Engine) broadcastRaw(payload []byte) {
	e.subMu.Lock()
	for ch := range e.subscribers {
		select {
		case ch <- payload:
		default:
		}
	}
	e.subMu.Unlock()
}

func (e *Engine) broadcastState() {
	snap := e.Snapshot()
	data, err := json.Marshal(struct {
		Type string         `json:"type"`
		Data EngineSnapshot `json:"data"`
	}{Type: "state", Data: snap})
	if err != nil {
		return
	}
	e.broadcastRaw(data)
}

func (e *Engine) broadcastTick(position, duration float64, playing bool, spectrum [audio.SpectrumBands]float32) {
	data, err := json.Marshal(struct {
		Type     string                          `json:"type"`
		Position float64                         `json:"position"`
		Duration float64                         `json:"duration"`
		Playing  bool                            `json:"playing"`
		Spectrum [audio.SpectrumBands]float32    `json:"spectrum"`
	}{
		Type:     "tick",
		Position: position,
		Duration: duration,
		Playing:  playing,
		Spectrum: spectrum,
	})
	if err != nil {
		return
	}
	e.broadcastRaw(data)
}

// BroadcastPetEvent emits real-time host desktop-pet events (gaze & scruff drag).
func (e *Engine) BroadcastPetEvent(eventType string, payload any) {
	data, err := json.Marshal(struct {
		Type string `json:"type"`
		Data any    `json:"data"`
	}{Type: eventType, Data: payload})
	if err != nil {
		return
	}
	e.broadcastRaw(data)
}

// Server serves the embedded Web UI and local JSON/WebSocket API bound strictly
// to localhost with a per-launch random token.
type Server struct {
	engine   *Engine
	listener net.Listener
	httpSrv  *http.Server
	token    string
	baseURL  string
	webFS    fs.FS

	winMu     sync.RWMutex
	winAction func(string)

	coverMu    sync.Mutex
	coverCache map[string]cachedCover
	coverOrder []string
}

type cachedCover struct {
	ctype string
	bytes []byte
}

func NewServer(engine *Engine, listenAddr string) (*Server, error) {
	if listenAddr == "" {
		listenAddr = "127.0.0.1:0"
	}
	ln, err := net.Listen("tcp", listenAddr)
	if err != nil {
		return nil, err
	}
	sub, err := fs.Sub(embeddedWebFS, "web")
	if err != nil {
		_ = ln.Close()
		return nil, err
	}
	var rawTok [24]byte
	_, _ = rand.Read(rawTok[:])
	token := hex.EncodeToString(rawTok[:])

	s := &Server{
		engine:     engine,
		listener:   ln,
		token:      token,
		baseURL:    "http://" + ln.Addr().String(),
		webFS:      sub,
		coverCache: make(map[string]cachedCover),
	}

	mux := http.NewServeMux()
	s.registerRoutes(mux)
	s.httpSrv = &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
	}
	go func() {
		_ = s.httpSrv.Serve(ln)
	}()
	return s, nil
}

func (s *Server) BaseURL() string { return s.baseURL }
func (s *Server) Token() string   { return s.token }

func (s *Server) SetWindowAction(fn func(string)) {
	s.winMu.Lock()
	s.winAction = fn
	s.winMu.Unlock()
}

func (s *Server) Close() {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	_ = s.httpSrv.Shutdown(ctx)
}

func (s *Server) authorized(r *http.Request) bool {
	got := r.Header.Get("X-HMusic-Token")
	if got == "" {
		got = r.URL.Query().Get("token")
	}
	return len(got) == len(s.token) && subtle.ConstantTimeCompare([]byte(got), []byte(s.token)) == 1
}

func (s *Server) requireAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !s.authorized(r) {
			writeErr(w, http.StatusUnauthorized, errors.New("unauthorized"))
			return
		}
		next(w, r)
	}
}

func (s *Server) registerRoutes(mux *http.ServeMux) {
	fileServer := http.FileServer(http.FS(s.webFS))
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/" || r.URL.Path == "/index.html" {
			raw, err := fs.ReadFile(s.webFS, "index.html")
			if err != nil {
				http.NotFound(w, r)
				return
			}
			html := strings.Replace(string(raw), "</head>", `  <meta name="hmusic-token" content="`+s.token+`">`+"\n</head>", 1)
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Header().Set("Cache-Control", "no-store")
			_, _ = io.WriteString(w, html)
			return
		}
		fileServer.ServeHTTP(w, r)
	})

	mux.HandleFunc("/ws", s.requireAuth(s.handleWS))
	mux.HandleFunc("/api/bootstrap", s.requireAuth(s.handleBootstrap))
	mux.HandleFunc("/api/auth/huawei/login", s.requireAuth(s.handleHuaweiLogin))
	mux.HandleFunc("/api/auth/huawei/verify", s.requireAuth(s.handleHuaweiVerify))
	mux.HandleFunc("/api/auth/huawei/logout", s.requireAuth(s.handleHuaweiLogout))
	mux.HandleFunc("/api/search", s.requireAuth(s.handleSearch))
	mux.HandleFunc("/api/favorites", s.requireAuth(s.handleFavorites))
	mux.HandleFunc("/api/favorites/import", s.requireAuth(s.handleFavoritesImport))
	mux.HandleFunc("/api/favorites/toggle", s.requireAuth(s.handleFavoritesToggle))
	mux.HandleFunc("/api/playlists", s.requireAuth(s.handlePlaylists))
	mux.HandleFunc("/api/playlists/remote", s.requireAuth(s.handleRemotePlaylists))
	mux.HandleFunc("/api/playlists/import", s.requireAuth(s.handleImportPlaylist))
	mux.HandleFunc("/api/playlists/", s.requireAuth(s.handlePlaylistItem))
	mux.HandleFunc("/api/album/", s.requireAuth(s.handleAlbum))
	mux.HandleFunc("/api/artist/", s.requireAuth(s.handleArtist))
	mux.HandleFunc("/api/history", s.requireAuth(s.handleHistory))
	mux.HandleFunc("/api/playback/play", s.requireAuth(s.handlePlay))
	mux.HandleFunc("/api/playback/toggle", s.requireAuth(s.handleToggle))
	mux.HandleFunc("/api/playback/next", s.requireAuth(s.handleNext))
	mux.HandleFunc("/api/playback/prev", s.requireAuth(s.handlePrev))
	mux.HandleFunc("/api/playback/seek", s.requireAuth(s.handleSeek))
	mux.HandleFunc("/api/playback/volume", s.requireAuth(s.handleVolume))
	mux.HandleFunc("/api/playback/mode", s.requireAuth(s.handleMode))
	mux.HandleFunc("/api/playback/quality", s.requireAuth(s.handleQuality))
	mux.HandleFunc("/api/playback/eq", s.requireAuth(s.handleEQ))
	mux.HandleFunc("/api/queue", s.requireAuth(s.handleQueue))
	mux.HandleFunc("/api/queue/select", s.requireAuth(s.handleQueueSelect))
	mux.HandleFunc("/api/queue/remove", s.requireAuth(s.handleQueueRemove))
	mux.HandleFunc("/api/queue/clear", s.requireAuth(s.handleQueueClear))
	mux.HandleFunc("/api/lyrics", s.requireAuth(s.handleLyrics))
	mux.HandleFunc("/api/lyrics/offset", s.requireAuth(s.handleLyricOffset))
	mux.HandleFunc("/api/settings", s.requireAuth(s.handleSettings))
	mux.HandleFunc("/api/app/open-data-dir", s.requireAuth(s.handleOpenDataDir))
	mux.HandleFunc("/api/cover", s.requireAuth(s.handleCover))
	mux.HandleFunc("/api/window/", s.requireAuth(s.handleWindow))
}

var wsUpgrader = websocket.Upgrader{
	CheckOrigin: func(r *http.Request) bool { return true },
}

func (s *Server) handleWS(w http.ResponseWriter, r *http.Request) {
	conn, err := wsUpgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	ch := s.engine.subscribe()
	defer func() {
		s.engine.unsubscribe(ch)
		_ = conn.Close()
	}()

	if initData, err := json.Marshal(struct {
		Type string         `json:"type"`
		Data EngineSnapshot `json:"data"`
	}{Type: "state", Data: s.engine.Snapshot()}); err == nil {
		_ = conn.WriteMessage(websocket.TextMessage, initData)
	}

	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			if _, _, err := conn.ReadMessage(); err != nil {
				return
			}
		}
	}()

	for {
		select {
		case <-done:
			return
		case msg, ok := <-ch:
			if !ok {
				return
			}
			_ = conn.SetWriteDeadline(time.Now().Add(3 * time.Second))
			if err := conn.WriteMessage(websocket.TextMessage, msg); err != nil {
				return
			}
		}
	}
}

func (s *Server) handleBootstrap(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, s.engine.Snapshot())
}

func (s *Server) handleHuaweiLogin(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, errors.New("method not allowed"))
		return
	}
	status, err := s.engine.LoginHuawei(r.Context())
	if err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	writeJSON(w, http.StatusOK, status)
}

func (s *Server) handleHuaweiVerify(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, errors.New("method not allowed"))
		return
	}
	status, err := s.engine.VerifyHuawei(r.Context())
	if err != nil {
		writeErr(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, status)
}

func (s *Server) handleHuaweiLogout(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, errors.New("method not allowed"))
		return
	}
	if err := s.engine.LogoutHuawei(); err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleSearch(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query().Get("q")
	cursor := r.URL.Query().Get("cursor")
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	if q == "" {
		writeJSON(w, http.StatusOK, map[string]any{"items": []music.Track{}, "hasMore": false, "next": ""})
		return
	}
	page, err := s.engine.Search(r.Context(), q, cursor, limit)
	if err != nil {
		writeErr(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, page)
}

func (s *Server) handleFavorites(w http.ResponseWriter, r *http.Request) {
	rows := s.engine.Favorites()
	tracks := make([]music.Track, 0, len(rows))
	for _, row := range rows {
		tracks = append(tracks, CanonicalToTrack(row))
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": tracks, "total": len(tracks)})
}

func (s *Server) handleFavoritesImport(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, errors.New("method not allowed"))
		return
	}
	res, err := s.engine.ImportFavorites(r.Context())
	if err != nil {
		writeErr(w, http.StatusBadGateway, err)
		return
	}
	rows := s.engine.Favorites()
	tracks := make([]music.Track, 0, len(rows))
	for _, row := range rows {
		tracks = append(tracks, CanonicalToTrack(row))
	}
	writeJSON(w, http.StatusOK, map[string]any{"result": res, "items": tracks})
}

func (s *Server) handleFavoritesToggle(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, errors.New("method not allowed"))
		return
	}
	var track music.Track
	if err := decodeBody(r, &track); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	fav, err := s.engine.ToggleFavorite(r.Context(), track)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"favorite": fav})
}

func (s *Server) handlePlaylists(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		items, err := s.engine.Playlists(r.Context())
		if err != nil {
			writeErr(w, http.StatusInternalServerError, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"items": items})
	case http.MethodPost:
		var body struct {
			Name        string `json:"name"`
			Description string `json:"description"`
		}
		if err := decodeBody(r, &body); err != nil {
			writeErr(w, http.StatusBadRequest, err)
			return
		}
		pl, err := s.engine.CreatePlaylist(r.Context(), body.Name, body.Description)
		if err != nil {
			writeErr(w, http.StatusBadRequest, err)
			return
		}
		writeJSON(w, http.StatusOK, pl)
	default:
		writeErr(w, http.StatusMethodNotAllowed, errors.New("method not allowed"))
	}
}

func (s *Server) handleRemotePlaylists(w http.ResponseWriter, r *http.Request) {
	items, err := s.engine.RemotePlaylists(r.Context())
	if err != nil {
		writeErr(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *Server) handleImportPlaylist(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, errors.New("method not allowed"))
		return
	}
	var remote music.Playlist
	if err := decodeBody(r, &remote); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	pl, err := s.engine.ImportRemotePlaylist(r.Context(), remote)
	if err != nil {
		writeErr(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, pl)
}

func (s *Server) handlePlaylistItem(w http.ResponseWriter, r *http.Request) {
	rest := strings.TrimPrefix(r.URL.Path, "/api/playlists/")
	parts := strings.Split(strings.Trim(rest, "/"), "/")
	if len(parts) == 0 || parts[0] == "" {
		http.NotFound(w, r)
		return
	}
	id := parts[0]
	if len(parts) == 1 && r.Method == http.MethodDelete {
		if err := s.engine.DeletePlaylist(r.Context(), id); err != nil {
			writeErr(w, http.StatusBadRequest, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
		return
	}
	if len(parts) == 2 && parts[1] == "tracks" {
		switch r.Method {
		case http.MethodGet:
			pl, rows, err := s.engine.PlaylistTracks(r.Context(), id)
			if err != nil {
				writeErr(w, http.StatusNotFound, err)
				return
			}
			tracks := make([]music.Track, 0, len(rows))
			for _, row := range rows {
				tracks = append(tracks, CanonicalToTrack(row))
			}
			writeJSON(w, http.StatusOK, map[string]any{"playlist": pl, "items": tracks})
		case http.MethodPost:
			var track music.Track
			if err := decodeBody(r, &track); err != nil {
				writeErr(w, http.StatusBadRequest, err)
				return
			}
			if err := s.engine.AddTrackToPlaylist(r.Context(), id, track); err != nil {
				writeErr(w, http.StatusBadRequest, err)
				return
			}
			writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
		default:
			writeErr(w, http.StatusMethodNotAllowed, errors.New("method not allowed"))
		}
		return
	}
	if len(parts) == 3 && parts[1] == "tracks" && r.Method == http.MethodDelete {
		if err := s.engine.RemoveTrackFromPlaylist(r.Context(), id, parts[2]); err != nil {
			writeErr(w, http.StatusBadRequest, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
		return
	}
	http.NotFound(w, r)
}

func (s *Server) handleAlbum(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimPrefix(r.URL.Path, "/api/album/")
	cursor := r.URL.Query().Get("cursor")
	detail, err := s.engine.AlbumDetail(r.Context(), id, cursor)
	if err != nil {
		writeErr(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, detail)
}

func (s *Server) handleArtist(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimPrefix(r.URL.Path, "/api/artist/")
	detail, err := s.engine.ArtistDetail(r.Context(), id)
	if err != nil {
		writeErr(w, http.StatusBadGateway, err)
		return
	}
	writeJSON(w, http.StatusOK, detail)
}

func (s *Server) handleHistory(w http.ResponseWriter, r *http.Request) {
	local, remote := s.engine.History(r.Context())
	writeJSON(w, http.StatusOK, map[string]any{"local": local, "remote": remote})
}

func (s *Server) handlePlay(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, errors.New("method not allowed"))
		return
	}
	var body struct {
		Track  *music.Track  `json:"track,omitempty"`
		Tracks []music.Track `json:"tracks,omitempty"`
		Index  int           `json:"index"`
	}
	if err := decodeBody(r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	if len(body.Tracks) > 0 {
		s.engine.PlayTracks(body.Tracks, body.Index)
	} else if body.Track != nil {
		s.engine.EnqueueAndPlay(*body.Track)
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleToggle(w http.ResponseWriter, r *http.Request) {
	s.engine.TogglePlay()
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleNext(w http.ResponseWriter, r *http.Request) {
	s.engine.StepPlayback(1)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handlePrev(w http.ResponseWriter, r *http.Request) {
	s.engine.StepPlayback(-1)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleSeek(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Position float64 `json:"position"`
	}
	if err := decodeBody(r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	_ = s.engine.Seek(body.Position)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleVolume(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Volume float64 `json:"volume"`
	}
	if err := decodeBody(r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	s.engine.SetVolume(body.Volume)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleMode(w http.ResponseWriter, r *http.Request) {
	var body struct {
		RepeatMode string `json:"repeatMode"`
		Shuffle    bool   `json:"shuffle"`
	}
	if err := decodeBody(r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	s.engine.SetMode(body.RepeatMode, body.Shuffle)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleQuality(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Quality string `json:"quality"`
	}
	if err := decodeBody(r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	s.engine.SetQuality(body.Quality)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleEQ(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		snap := s.engine.Snapshot()
		writeJSON(w, http.StatusOK, map[string]any{"eq": snap.EQ, "presets": snap.EQPresets})
		return
	}
	var cfg audio.EQConfig
	if err := decodeBody(r, &cfg); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	updated := s.engine.SetEQ(cfg)
	writeJSON(w, http.StatusOK, updated)
}

func (s *Server) handleQueue(w http.ResponseWriter, r *http.Request) {
	snap := s.engine.Snapshot()
	writeJSON(w, http.StatusOK, map[string]any{"items": snap.Queue, "index": snap.QueueIndex})
}

func (s *Server) handleQueueSelect(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Index int `json:"index"`
	}
	if err := decodeBody(r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	s.engine.SelectQueueIndex(body.Index)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleQueueRemove(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Index int `json:"index"`
	}
	if err := decodeBody(r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	s.engine.RemoveQueueIndex(body.Index)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleQueueClear(w http.ResponseWriter, r *http.Request) {
	s.engine.ClearQueue()
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleLyrics(w http.ResponseWriter, r *http.Request) {
	snap := s.engine.Snapshot()
	writeJSON(w, http.StatusOK, map[string]any{"lines": snap.Lyrics, "source": snap.LyricSource, "offset": snap.LyricOffset})
}

func (s *Server) handleLyricOffset(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Offset float64 `json:"offset"`
	}
	if err := decodeBody(r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	val := s.engine.SetLyricOffset(body.Offset)
	writeJSON(w, http.StatusOK, map[string]float64{"offset": val})
}

func (s *Server) handleSettings(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, errors.New("method not allowed"))
		return
	}
	var body struct {
		ThirdPartyLyrics *bool `json:"thirdPartyLyrics,omitempty"`
		CloseToTray      *bool `json:"closeToTray,omitempty"`
	}
	if err := decodeBody(r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	s.engine.UpdateSettings(body.ThirdPartyLyrics, body.CloseToTray)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleCover(w http.ResponseWriter, r *http.Request) {
	raw := r.URL.Query().Get("url")
	if raw == "" || !s.engine.resClient.Allows(raw) {
		http.NotFound(w, r)
		return
	}
	s.coverMu.Lock()
	cached, ok := s.coverCache[raw]
	s.coverMu.Unlock()
	if !ok {
		data, err := s.engine.resClient.Bytes(r.Context(), raw, 4*1024*1024)
		if err != nil || len(data) == 0 {
			http.NotFound(w, r)
			return
		}
		cached = cachedCover{
			ctype: http.DetectContentType(data),
			bytes: data,
		}
		s.coverMu.Lock()
		if _, exists := s.coverCache[raw]; !exists {
			if len(s.coverOrder) >= 64 {
				oldest := s.coverOrder[0]
				s.coverOrder = s.coverOrder[1:]
				delete(s.coverCache, oldest)
			}
			s.coverOrder = append(s.coverOrder, raw)
			s.coverCache[raw] = cached
		}
		s.coverMu.Unlock()
	}
	w.Header().Set("Content-Type", cached.ctype)
	w.Header().Set("Cache-Control", "public, max-age=3600")
	_, _ = w.Write(cached.bytes)
}

func (s *Server) handleWindow(w http.ResponseWriter, r *http.Request) {
	action := strings.TrimPrefix(r.URL.Path, "/api/window/")
	switch action {
	case "mini":
		var body struct {
			Mini *bool `json:"mini,omitempty"`
		}
		_ = decodeBody(r, &body)
		next := !s.engine.MiniMode()
		if body.Mini != nil {
			next = *body.Mini
		}
		s.engine.SetMiniMode(next)
		if next {
			action = "mini-enter"
		} else {
			action = "mini-exit"
		}
	case "normal":
		s.engine.SetMiniMode(false)
		action = "mini-exit"
	case "pet":
		var body struct {
			Open *bool `json:"open,omitempty"`
		}
		_ = decodeBody(r, &body)
		next := !s.engine.PetOpen()
		if body.Open != nil {
			next = *body.Open
		}
		s.engine.SetPetOpen(next)
		if next {
			action = "pet-show"
		} else {
			action = "pet-hide"
		}
	case "pet-close":
		s.engine.SetPetOpen(false)
		action = "pet-hide"
	case "pet-drag":
		action = "pet-drag"
	}
	s.winMu.RLock()
	fn := s.winAction
	s.winMu.RUnlock()
	if fn != nil {
		fn(action)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":       true,
		"miniMode": s.engine.MiniMode(),
		"petOpen":  s.engine.PetOpen(),
	})
}

func (s *Server) handleOpenDataDir(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, errors.New("method not allowed"))
		return
	}
	dir := s.engine.DataDir()
	if err := openFolderInExplorer(dir); err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "dataDir": dir})
}

func decodeBody(r *http.Request, out any) error {
	defer r.Body.Close()
	return json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(out)
}

func writeJSON(w http.ResponseWriter, code int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(value)
}

func writeErr(w http.ResponseWriter, code int, err error) {
	writeJSON(w, code, map[string]string{"error": err.Error()})
}
