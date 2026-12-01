package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"tinglan/native/internal/appmeta"
	"tinglan/native/internal/audio"
	"tinglan/native/internal/canonical"
	"tinglan/native/internal/librarydb"
	"tinglan/native/internal/lyrics"
	"tinglan/native/internal/media"
	"tinglan/native/internal/music"
	"tinglan/native/internal/playback"
	queuepkg "tinglan/native/internal/player"
	"tinglan/native/internal/resource"
	"tinglan/native/internal/source"
	"tinglan/native/internal/storage"
	"tinglan/native/internal/webauth"
)

// Engine owns the application state, canonical SQLite library, direct Huawei
// adapter, playback queue, audio player, EQ/spectrum state, and live listeners.
type Engine struct {
	store     *storage.Store
	lib       *canonical.Library
	huawei    *huaweiBuiltin
	registry  *source.Registry
	resolver  *playback.Resolver
	resClient *resource.Client
	mediaCtrl *media.Controller

	mu               sync.RWMutex
	settings         storage.Settings
	eq               audio.EQConfig
	queue            queuepkg.Queue
	player           *audio.Player
	playbackCancel   context.CancelFunc
	playbackGen      uint64
	resolving        bool
	playbackError    string
	currentAccess    music.Access
	currentQuality   string
	resolvedDuration float64
	lyricLines       []lyrics.Line
	lyricSource      string
	lyricOffset      float64
	lyricTrackKey    string
	localHistory     []music.Track
	authState        source.AuthStatus
	lastStatusMsg    string
	miniMode         bool
	petOpen          bool

	subMu       sync.Mutex
	subscribers map[chan []byte]struct{}
	stopCh      chan struct{}
	stopOnce    sync.Once
}

// EngineSnapshot is the JSON-serializable state delivered to the Web UI.
type EngineSnapshot struct {
	AppName        string              `json:"appName"`
	Version        string              `json:"version"`
	Auth           source.AuthStatus   `json:"auth"`
	Playing        bool                `json:"playing"`
	Resolving      bool                `json:"resolving"`
	Position       float64             `json:"position"`
	Duration       float64             `json:"duration"`
	Volume         float64             `json:"volume"`
	Quality        string              `json:"quality"`
	ActualQuality  string              `json:"actualQuality"`
	Access         string              `json:"access"`
	RepeatMode     string              `json:"repeatMode"`
	Shuffle        bool                `json:"shuffle"`
	PlaybackError  string              `json:"playbackError,omitempty"`
	CurrentTrack   *music.Track        `json:"currentTrack,omitempty"`
	Queue          []music.Track       `json:"queue"`
	QueueIndex     int                 `json:"queueIndex"`
	Lyrics         []lyrics.Line       `json:"lyrics"`
	LyricSource    string              `json:"lyricSource,omitempty"`
	LyricOffset    float64             `json:"lyricOffset"`
	EQ             audio.EQConfig      `json:"eq"`
	EQPresets      map[string][10]float64 `json:"eqPresets"`
	ThirdPartyLrc  bool                `json:"thirdPartyLyrics"`
	CloseToTray    bool                `json:"closeToTray"`
	MiniMode       bool                `json:"miniMode"`
	PetOpen        bool                `json:"petOpen"`
	DataDir        string              `json:"dataDir,omitempty"`
	StatusMessage  string              `json:"statusMessage,omitempty"`
}

// NewEngine initializes the profile store, SQLite canonical library, built-in
// Huawei Music adapter, and Windows SMTC controller.
func NewEngine(profileDir string, enableMedia bool) (*Engine, error) {
	if profileDir == "" {
		var err error
		profileDir, err = defaultProfileDir()
		if err != nil {
			return nil, err
		}
	}
	if err := ensureDirWritable(profileDir); err != nil {
		return nil, err
	}
	webauth.SetTempDir(filepath.Join(profileDir, "tmp"))
	store := storage.New(profileDir)
	settings, _ := store.LoadSettings()
	settings.Sanitize()

	lib, err := canonical.Open(profileDir)
	if err != nil {
		return nil, fmt.Errorf("open canonical library: %w", err)
	}

	hw := newHuaweiBuiltin(store)
	reg := source.NewRegistry()
	_ = reg.RegisterSource(hw.Adapter())

	domains := append([]string(nil), hw.Adapter().Describe().ResourceDomains...)
	resClient := resource.NewFor(domains)

	e := &Engine{
		store:       store,
		lib:         lib,
		huawei:      hw,
		registry:    reg,
		resolver:    playback.New(reg),
		resClient:   resClient,
		settings:    settings,
		eq:          audio.EQConfig{Enabled: settings.EQ.Enabled, Preset: settings.EQ.Preset, Gains: settings.EQ.Gains},
		subscribers: make(map[chan []byte]struct{}),
		stopCh:      make(chan struct{}),
	}
	e.eq.Sanitize()
	e.authState = hw.Status(context.Background())

	if saved, err := store.LoadQueue(); err == nil && len(saved.Tracks) > 0 {
		e.queue.Mode = settings.RepeatMode
		e.queue.Shuffle = settings.Shuffle
		e.queue.Replace(saved.Tracks, saved.Index)
		e.queue.Position = saved.Position
	} else {
		e.queue.Mode = settings.RepeatMode
		e.queue.Shuffle = settings.Shuffle
	}

	if hist, err := store.LoadHistory(); err == nil {
		e.localHistory = hist
	}

	if cur := e.queue.Current(); cur != nil {
		e.loadCachedLyricsFor(*cur)
	}

	if enableMedia {
		e.mediaCtrl = media.New(func(ev media.Event) {
			switch ev.Command {
			case 1:
				e.SetPlaying(true)
			case 2:
				e.SetPlaying(false)
			case 3:
				e.StepPlayback(-1)
			case 4:
				e.StepPlayback(1)
			case 5:
				_ = e.Seek(ev.Position)
			}
		})
	}

	go e.watchPlayback()
	return e, nil
}

func defaultProfileDir() (string, error) {
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	if resolved, err := filepath.EvalSymlinks(exe); err == nil && resolved != "" {
		exe = resolved
	}
	return filepath.Join(filepath.Dir(exe), "data"), nil
}

func ensureDirWritable(dir string) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("create data dir: %w", err)
	}
	probe, err := os.CreateTemp(dir, ".write-test-*")
	if err != nil {
		return fmt.Errorf("data dir is not writable (please install to a user-writable directory): %w", err)
	}
	name := probe.Name()
	_ = probe.Close()
	_ = os.Remove(name)
	return nil
}

// DataDir returns the resolved local data directory path.
func (e *Engine) DataDir() string {
	if e.store == nil {
		return ""
	}
	return e.store.Dir()
}

// Close stops playback, closes the library database, and releases media hooks.
func (e *Engine) Close() {
	e.stopOnce.Do(func() {
		close(e.stopCh)
		e.saveQueue()
		e.mu.Lock()
		if e.playbackCancel != nil {
			e.playbackCancel()
			e.playbackCancel = nil
		}
		p := e.player
		e.player = nil
		e.mu.Unlock()
		if p != nil {
			p.Close()
		}
		if e.mediaCtrl != nil {
			e.mediaCtrl.Close()
		}
		if e.lib != nil {
			_ = e.lib.Close()
		}
	})
}

func (e *Engine) saveQueue() {
	e.mu.RLock()
	tracks := append([]music.Track(nil), e.queue.Tracks...)
	idx := e.queue.Index
	pos := e.queue.Position
	if e.player != nil {
		pos = e.player.Snapshot().Position
	}
	e.mu.RUnlock()
	_ = e.store.SaveQueue(storage.SavedQueue{
		Tracks:   tracks,
		Index:    idx,
		Position: pos,
	})
}

func (e *Engine) Snapshot() EngineSnapshot {
	e.mu.RLock()
	defer e.mu.RUnlock()
	pos := e.queue.Position
	dur := e.resolvedDuration
	playing := false
	if e.player != nil {
		st := e.player.Snapshot()
		pos = st.Position
		if st.Duration > 0 {
			dur = st.Duration
		}
		playing = st.Playing
	}
	var curCopy *music.Track
	if cur := e.queue.Current(); cur != nil {
		c := *cur
		if dur <= 0 && c.Duration != nil {
			dur = *c.Duration
		}
		curCopy = &c
	}
	queueCopy := append([]music.Track(nil), e.queue.Tracks...)
	lrcCopy := append([]lyrics.Line(nil), e.lyricLines...)
	return EngineSnapshot{
		AppName:       appmeta.DisplayName,
		Version:       appmeta.Version,
		Auth:          e.authState,
		Playing:       playing,
		Resolving:     e.resolving,
		Position:      pos,
		Duration:      dur,
		Volume:        e.settings.Volume,
		Quality:       e.settings.Quality,
		ActualQuality: e.currentQuality,
		Access:        e.currentAccess.String(),
		RepeatMode:    e.settings.RepeatMode,
		Shuffle:       e.settings.Shuffle,
		PlaybackError: e.playbackError,
		CurrentTrack:  curCopy,
		Queue:         queueCopy,
		QueueIndex:    e.queue.Index,
		Lyrics:        lrcCopy,
		LyricSource:   e.lyricSource,
		LyricOffset:   e.lyricOffset,
		EQ:            e.eq,
		EQPresets:     audio.EQPresets(),
		ThirdPartyLrc: e.settings.ThirdPartyLyrics,
		CloseToTray:   e.settings.CloseToTray,
		MiniMode:      e.miniMode,
		PetOpen:       e.petOpen,
		DataDir:       e.DataDir(),
		StatusMessage: e.lastStatusMsg,
	}
}

func (e *Engine) watchPlayback() {
	ticker := time.NewTicker(33 * time.Millisecond)
	defer ticker.Stop()
	lastBroadcast := time.Time{}
	wasPlaying := false
	for {
		select {
		case <-e.stopCh:
			return
		case <-ticker.C:
			e.mu.RLock()
			p := e.player
			cur := e.queue.Current()
			var title, artist string
			if cur != nil {
				title, artist = cur.Title, cur.ArtistText()
			}
			e.mu.RUnlock()

			if p == nil {
				if wasPlaying {
					wasPlaying = false
					e.broadcastState()
				}
				continue
			}

			st := p.Snapshot()
			if st.Ended {
				e.onTrackEnded()
				continue
			}
			if st.Failed {
				e.mu.Lock()
				e.playbackError = "音频流解码中断"
				e.mu.Unlock()
				p.Close()
				e.mu.Lock()
				if e.player == p {
					e.player = nil
				}
				e.mu.Unlock()
				e.broadcastState()
				continue
			}

			if e.mediaCtrl != nil && title != "" {
				e.mediaCtrl.Update(title, artist, st.Duration, st.Position, st.Playing)
			}

			if st.Playing || wasPlaying || time.Since(lastBroadcast) >= 250*time.Millisecond {
				spec := p.Spectrum()
				e.broadcastTick(st.Position, st.Duration, st.Playing, spec)
				lastBroadcast = time.Now()
				if st.Playing != wasPlaying {
					wasPlaying = st.Playing
					e.broadcastState()
				}
			}
		}
	}
}

func (e *Engine) onTrackEnded() {
	e.mu.Lock()
	if e.player != nil {
		e.player.Close()
		e.player = nil
	}
	advanced := e.queue.Step(1, true)
	e.mu.Unlock()
	if advanced {
		e.playCurrent()
	} else {
		e.broadcastState()
	}
}

// LoginHuawei triggers WebView2 authorization and updates engine auth state.
func (e *Engine) LoginHuawei(ctx context.Context) (source.AuthStatus, error) {
	status, err := e.huawei.SignIn(ctx)
	e.mu.Lock()
	e.authState = status
	if err == nil {
		e.lastStatusMsg = "已登录华为音乐"
	}
	e.mu.Unlock()
	e.broadcastState()
	return status, err
}

// VerifyHuawei checks the current Huawei session against the remote server.
func (e *Engine) VerifyHuawei(ctx context.Context) (source.AuthStatus, error) {
	status, err := e.huawei.Verify(ctx)
	e.mu.Lock()
	e.authState = status
	e.mu.Unlock()
	e.broadcastState()
	return status, err
}

// LogoutHuawei clears the stored Huawei session while preserving local library.
func (e *Engine) LogoutHuawei() error {
	err := e.huawei.Logout()
	_ = e.lib.DisableSource(music.SourceHuawei)
	e.mu.Lock()
	e.authState = source.AuthStatus{State: source.AuthSignedOut}
	e.lastStatusMsg = "已退出华为音乐账号"
	e.mu.Unlock()
	e.broadcastState()
	return err
}

// Search queries Huawei Music tracks directly.
func (e *Engine) Search(ctx context.Context, query, cursor string, limit int) (source.Page[music.Track], error) {
	if limit <= 0 || limit > 50 {
		limit = 30
	}
	return e.huawei.Adapter().Catalog().Search(ctx, source.SearchRequest{
		Query:  strings.TrimSpace(query),
		Cursor: cursor,
		Limit:  limit,
	})
}

// Favorites returns all tracks in 我的收藏 from the canonical SQLite library.
func (e *Engine) Favorites() []music.CanonicalTrack {
	rows := e.lib.Snapshot()
	out := make([]music.CanonicalTrack, 0, len(rows))
	for _, r := range rows {
		if r.Favorite {
			out = append(out, r)
		}
	}
	return out
}

// ImportFavorites fetches the user's Huawei favorites and merges them into the
// canonical local SQLite library.
func (e *Engine) ImportFavorites(ctx context.Context) (canonical.ImportResult, error) {
	res, err := e.lib.Import(ctx, e.huawei.Adapter(), source.Collection{Kind: "favorites", Name: "收藏"}, nil, music.MatchPolicy{}, nil)
	if err == nil {
		e.mu.Lock()
		e.lastStatusMsg = fmt.Sprintf("已同步收藏：新增 %d 首，更新 %d 首", res.Added, res.Refreshed)
		e.mu.Unlock()
		e.broadcastState()
	}
	return res, err
}

// ToggleFavorite adds or removes a track from the local favorites list.
func (e *Engine) ToggleFavorite(ctx context.Context, track music.Track) (bool, error) {
	if track.Source == "" {
		track.Source = music.SourceHuawei
	}
	if row, ok := e.lib.Row(track.ID); ok && row.Favorite {
		return false, e.lib.Delete(row.ID)
	}
	if row, ok := e.lib.RowForLink(track.Source, track.ID); ok && row.Favorite {
		return false, e.lib.Delete(row.ID)
	}
	if _, err := e.lib.Add(ctx, track, nil, music.MatchPolicy{}); err != nil {
		return false, err
	}
	return true, nil
}

// Playlists returns all local and imported playlists in SQLite.
func (e *Engine) Playlists(ctx context.Context) ([]librarydb.Playlist, error) {
	return e.lib.Playlists(ctx)
}

// RemotePlaylists fetches the user's Huawei Music playlists.
func (e *Engine) RemotePlaylists(ctx context.Context) ([]music.Playlist, error) {
	page, err := e.huawei.Adapter().Catalog().Playlists(ctx, source.PlaylistRequest{Limit: 100})
	if err != nil {
		return nil, err
	}
	return page.Items, nil
}

// CreatePlaylist creates a new local playlist.
func (e *Engine) CreatePlaylist(ctx context.Context, name, description string) (librarydb.Playlist, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return librarydb.Playlist{}, errors.New("歌单名称不能为空")
	}
	return e.lib.CreatePlaylist(ctx, name, strings.TrimSpace(description))
}

// DeletePlaylist deletes a playlist by local ID.
func (e *Engine) DeletePlaylist(ctx context.Context, id string) error {
	return e.lib.DeletePlaylist(ctx, id)
}

// PlaylistTracks returns the ordered canonical tracks inside a local/imported playlist.
func (e *Engine) PlaylistTracks(ctx context.Context, id string) (librarydb.Playlist, []music.CanonicalTrack, error) {
	pl, err := e.lib.Playlist(ctx, id)
	if err != nil {
		return librarydb.Playlist{}, nil, err
	}
	ids, err := e.lib.PlaylistTracks(ctx, id)
	if err != nil {
		return pl, nil, err
	}
	tracks, err := e.lib.Tracks(ctx, ids)
	return pl, tracks, err
}

// AddTrackToPlaylist ensures the track exists in the canonical library and appends it to a local playlist.
func (e *Engine) AddTrackToPlaylist(ctx context.Context, playlistID string, track music.Track) error {
	if track.Source == "" {
		track.Source = music.SourceHuawei
	}
	trackID := ""
	if row, ok := e.lib.Row(track.ID); ok {
		trackID = row.ID
	} else if row, ok := e.lib.RowForLink(track.Source, track.ID); ok {
		trackID = row.ID
	} else {
		var err error
		trackID, err = e.lib.AddToLibrary(ctx, track, nil, music.MatchPolicy{})
		if err != nil {
			return err
		}
	}
	return e.lib.AddToPlaylist(ctx, playlistID, trackID)
}

// RemoveTrackFromPlaylist removes a canonical track from a local playlist.
func (e *Engine) RemoveTrackFromPlaylist(ctx context.Context, playlistID, trackID string) error {
	return e.lib.RemoveFromPlaylist(ctx, playlistID, trackID)
}

// ImportRemotePlaylist fetches a Huawei Music playlist page-by-page and mirrors it locally.
func (e *Engine) ImportRemotePlaylist(ctx context.Context, remote music.Playlist) (librarydb.Playlist, error) {
	var canonicalIDs []string
	cursor := ""
	for pageNum := 0; pageNum < 100; pageNum++ {
		detail, err := e.huawei.Adapter().Catalog().PlaylistDetail(ctx, source.EntityRequest{
			Ref:    source.EntityRef{Source: music.SourceHuawei, ID: remote.ID, PlaylistKind: remote.Kind},
			Cursor: cursor,
			Limit:  50,
		})
		if err != nil {
			return librarydb.Playlist{}, err
		}
		for _, t := range detail.Tracks {
			cid, err := e.lib.AddToLibrary(ctx, t, nil, music.MatchPolicy{})
			if err != nil {
				return librarydb.Playlist{}, err
			}
			canonicalIDs = append(canonicalIDs, cid)
		}
		if !detail.HasMore || detail.Next == "" || detail.Next == cursor {
			break
		}
		cursor = detail.Next
	}
	pl, err := e.lib.EnsureImportedPlaylist(ctx, music.SourceHuawei, remote.ID, remote.Name, remote.Description, remote.CoverURL)
	if err != nil {
		return librarydb.Playlist{}, err
	}
	if err := e.lib.ReplaceImportedMembers(ctx, pl.ID, canonicalIDs, remote.Name, remote.Description, remote.CoverURL); err != nil {
		return librarydb.Playlist{}, err
	}
	return e.lib.Playlist(ctx, pl.ID)
}

// AlbumDetail fetches album metadata and tracklist from Huawei Music.
func (e *Engine) AlbumDetail(ctx context.Context, id, cursor string) (source.AlbumDetail, error) {
	return e.huawei.Adapter().Catalog().AlbumDetail(ctx, source.EntityRequest{
		Ref:    source.EntityRef{Source: music.SourceHuawei, ID: id},
		Cursor: cursor,
		Limit:  50,
	})
}

// ArtistDetail fetches artist info, top tracks, and albums from Huawei Music.
func (e *Engine) ArtistDetail(ctx context.Context, id string) (source.ArtistDetail, error) {
	return e.huawei.Adapter().Catalog().ArtistDetail(ctx, source.EntityRequest{
		Ref:   source.EntityRef{Source: music.SourceHuawei, ID: id},
		Limit: 50,
	})
}

// History returns both local playback history and Huawei cloud history.
func (e *Engine) History(ctx context.Context) (local []music.Track, remote []music.Track) {
	e.mu.RLock()
	local = append([]music.Track(nil), e.localHistory...)
	e.mu.RUnlock()
	if page, err := e.huawei.Adapter().Catalog().History(ctx, source.PageRequest{Limit: 50}); err == nil {
		remote = page.Items
	}
	return local, remote
}

// PlayTracks replaces the queue with tracks and starts playing at index.
func (e *Engine) PlayTracks(tracks []music.Track, index int) {
	if len(tracks) == 0 {
		return
	}
	e.mu.Lock()
	e.queue.Replace(tracks, index)
	e.mu.Unlock()
	e.playCurrent()
}

// EnqueueAndPlay inserts or selects a single track and plays it immediately.
func (e *Engine) EnqueueAndPlay(track music.Track) {
	if track.Source == "" && !track.Collected {
		track.Source = music.SourceHuawei
	}
	e.mu.Lock()
	e.queue.Enqueue(track)
	e.mu.Unlock()
	e.playCurrent()
}

// SelectQueueIndex jumps to an item already in the queue.
func (e *Engine) SelectQueueIndex(index int) {
	e.mu.Lock()
	ok := e.queue.Select(index)
	e.mu.Unlock()
	if ok {
		e.playCurrent()
	}
}

// RemoveQueueIndex removes an item from the queue.
func (e *Engine) RemoveQueueIndex(index int) {
	e.mu.Lock()
	wasCurrent := e.queue.Remove(index)
	empty := len(e.queue.Tracks) == 0
	if empty && e.player != nil {
		e.player.Close()
		e.player = nil
	}
	e.mu.Unlock()
	e.saveQueue()
	if wasCurrent && !empty {
		e.playCurrent()
		return
	}
	e.broadcastState()
}

// ClearQueue empties the queue and stops audio.
func (e *Engine) ClearQueue() {
	e.mu.Lock()
	if e.playbackCancel != nil {
		e.playbackCancel()
		e.playbackCancel = nil
	}
	if e.player != nil {
		e.player.Close()
		e.player = nil
	}
	e.queue.Replace(nil, 0)
	e.lyricLines = nil
	e.lyricSource = ""
	e.playbackError = ""
	e.mu.Unlock()
	e.saveQueue()
	e.broadcastState()
}

// TogglePlay toggles play/pause, or starts resolving the current queue item if idle.
func (e *Engine) TogglePlay() {
	e.mu.RLock()
	p := e.player
	cur := e.queue.Current()
	e.mu.RUnlock()
	if p == nil {
		if cur != nil {
			e.playCurrent()
		}
		return
	}
	st := p.Snapshot()
	if st.Playing {
		p.Pause()
	} else {
		p.Play()
	}
	e.broadcastState()
}

// SetPlaying sets explicit play/pause state.
func (e *Engine) SetPlaying(play bool) {
	e.mu.RLock()
	p := e.player
	cur := e.queue.Current()
	e.mu.RUnlock()
	if p == nil {
		if play && cur != nil {
			e.playCurrent()
		}
		return
	}
	if play {
		p.Play()
	} else {
		p.Pause()
	}
	e.broadcastState()
}

// StepPlayback moves forward or backward in the queue.
func (e *Engine) StepPlayback(delta int) {
	e.mu.Lock()
	ok := e.queue.Step(delta, false)
	e.mu.Unlock()
	if ok {
		e.playCurrent()
	}
}

// Seek jumps to seconds in the current track.
func (e *Engine) Seek(seconds float64) error {
	e.mu.RLock()
	p := e.player
	e.mu.RUnlock()
	if p == nil {
		return errors.New("no active player")
	}
	err := p.Seek(seconds)
	if err == nil {
		e.broadcastState()
	}
	return err
}

// SetVolume updates playback volume [0..1].
func (e *Engine) SetVolume(v float64) {
	if v < 0 {
		v = 0
	} else if v > 1 {
		v = 1
	}
	e.mu.Lock()
	e.settings.Volume = v
	p := e.player
	s := e.settings
	e.mu.Unlock()
	if p != nil {
		_ = p.SetVolume(v)
	}
	_ = e.store.SaveSettings(s)
	e.broadcastState()
}

// SetQuality switches preferred quality ("standard" / "lossless").
func (e *Engine) SetQuality(q string) {
	if q != "lossless" {
		q = "standard"
	}
	e.mu.Lock()
	e.settings.Quality = q
	s := e.settings
	e.mu.Unlock()
	_ = e.store.SaveSettings(s)
	e.broadcastState()
}

// SetMode updates repeatMode ("off", "all", "one") and shuffle.
func (e *Engine) SetMode(repeatMode string, shuffle bool) {
	switch repeatMode {
	case "all", "one":
	default:
		repeatMode = "off"
	}
	e.mu.Lock()
	e.settings.RepeatMode = repeatMode
	e.settings.Shuffle = shuffle
	e.queue.Mode = repeatMode
	e.queue.SetShuffle(shuffle)
	s := e.settings
	e.mu.Unlock()
	_ = e.store.SaveSettings(s)
	e.broadcastState()
}

// SetEQ updates the 10-band graphic equalizer on the live player and persists it.
func (e *Engine) SetEQ(cfg audio.EQConfig) audio.EQConfig {
	cfg.Sanitize()
	if cfg.Preset != "custom" {
		if presetGains, ok := audio.EQPresets()[cfg.Preset]; ok && cfg.Gains == [10]float64{} {
			cfg.Gains = presetGains
		}
	}
	e.mu.Lock()
	e.eq = cfg
	e.settings.EQ = storage.EQSettings{Enabled: cfg.Enabled, Preset: cfg.Preset, Gains: cfg.Gains}
	p := e.player
	s := e.settings
	e.mu.Unlock()
	if p != nil {
		p.SetEQ(cfg)
	}
	_ = e.store.SaveSettings(s)
	e.broadcastState()
	return cfg
}

// UpdateSettings saves general preferences like thirdPartyLyrics / closeToTray.
func (e *Engine) UpdateSettings(thirdPartyLyrics, closeToTray *bool) {
	e.mu.Lock()
	if thirdPartyLyrics != nil {
		e.settings.ThirdPartyLyrics = *thirdPartyLyrics
	}
	if closeToTray != nil {
		e.settings.CloseToTray = *closeToTray
	}
	s := e.settings
	e.mu.Unlock()
	_ = e.store.SaveSettings(s)
	e.broadcastState()
}

// CloseToTray reports whether closing the main window should hide to tray.
func (e *Engine) CloseToTray() bool {
	e.mu.RLock()
	defer e.mu.RUnlock()
	return e.settings.CloseToTray
}

// MiniMode reports whether the player is currently in compact mini-window mode.
func (e *Engine) MiniMode() bool {
	e.mu.RLock()
	defer e.mu.RUnlock()
	return e.miniMode
}

// SetMiniMode updates compact mini-window state and broadcasts to UI clients.
func (e *Engine) SetMiniMode(on bool) bool {
	e.mu.Lock()
	changed := e.miniMode != on
	e.miniMode = on
	e.mu.Unlock()
	if changed {
		e.broadcastState()
	}
	return on
}

// PetOpen reports whether the floating DJ Cat desktop pet window is open.
func (e *Engine) PetOpen() bool {
	e.mu.RLock()
	defer e.mu.RUnlock()
	return e.petOpen
}

// SetPetOpen updates the desktop pet visibility state and broadcasts to UI clients.
func (e *Engine) SetPetOpen(on bool) bool {
	e.mu.Lock()
	changed := e.petOpen != on
	e.petOpen = on
	e.mu.Unlock()
	if changed {
		e.broadcastState()
	}
	return on
}

// SetLyricOffset adjusts per-track lyric timing offset in seconds (-10..+10).
func (e *Engine) SetLyricOffset(offset float64) float64 {
	if offset < -10 {
		offset = -10
	} else if offset > 10 {
		offset = 10
	}
	e.mu.Lock()
	e.lyricOffset = offset
	key := e.lyricTrackKey
	e.mu.Unlock()
	if key != "" {
		_ = e.store.SaveLyricOffset(key, offset)
	}
	e.broadcastState()
	return offset
}

func (e *Engine) playCurrent() {
	e.mu.Lock()
	if e.playbackCancel != nil {
		e.playbackCancel()
		e.playbackCancel = nil
	}
	if e.player != nil {
		e.player.Close()
		e.player = nil
	}
	cur := e.queue.Current()
	if cur == nil {
		e.resolving = false
		e.mu.Unlock()
		e.broadcastState()
		return
	}
	track := *cur
	e.playbackGen++
	gen := e.playbackGen
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	e.playbackCancel = cancel
	e.resolving = true
	e.playbackError = ""
	e.currentAccess = music.AccessUnknown
	e.currentQuality = e.settings.Quality
	e.resolvedDuration = 0
	if track.Duration != nil {
		e.resolvedDuration = *track.Duration
	}
	quality := e.settings.Quality
	vol := e.settings.Volume
	eqCfg := e.eq
	e.mu.Unlock()

	e.loadCachedLyricsFor(track)
	e.saveQueue()
	e.broadcastState()

	go func() {
		defer cancel()
		pb, resolvedTrack, err := e.resolveTrack(ctx, track, quality)
		if err != nil {
			e.mu.Lock()
			if e.playbackGen == gen {
				e.resolving = false
				e.playbackError = friendlyResolveError(err)
			}
			e.mu.Unlock()
			e.broadcastState()
			return
		}
		p, err := audio.OpenRemote(ctx, pb.URL)
		if err != nil {
			e.mu.Lock()
			if e.playbackGen == gen {
				e.resolving = false
				e.playbackError = "音频解码或拉流失败"
			}
			e.mu.Unlock()
			e.broadcastState()
			return
		}

		e.mu.Lock()
		if e.playbackGen != gen {
			e.mu.Unlock()
			p.Close()
			return
		}
		_ = p.SetVolume(vol)
		p.SetEQ(eqCfg)
		if e.queue.Position > 1 && e.queue.Current() != nil && e.queue.Current().ID == track.ID {
			_ = p.Seek(e.queue.Position)
			e.queue.Position = 0
		}
		p.Play()
		e.player = p
		e.resolving = false
		e.playbackError = ""
		e.currentAccess = pb.Access
		if pb.Quality != "" {
			e.currentQuality = pb.Quality
		}
		if st := p.Snapshot(); st.Duration > 0 {
			e.resolvedDuration = st.Duration
		} else if pb.Duration != nil && *pb.Duration > 0 {
			e.resolvedDuration = *pb.Duration
		}
		e.recordHistoryLocked(track)
		e.mu.Unlock()

		e.saveQueue()
		e.broadcastState()
		go e.loadLyricsAsync(gen, track, resolvedTrack, pb)
	}()
}

func (e *Engine) resolveTrack(ctx context.Context, track music.Track, quality string) (music.Playback, music.Track, error) {
	if row, ok := e.lib.Row(track.ID); ok {
		if track.OnlySource != "" {
			if link, found := row.Link(track.OnlySource); found {
				row.Links = []music.SourceLink{link}
			}
		}
		res, err := e.resolver.Resolve(ctx, row, quality)
		if err == nil {
			return res.Playback, res.Link.Track(), nil
		}
		return music.Playback{}, track, err
	}
	srcTrack := track
	if srcTrack.Source == "" {
		srcTrack.Source = music.SourceHuawei
	}
	src, ok := e.registry.Source(srcTrack.Source)
	if !ok {
		return music.Playback{}, srcTrack, errors.New("source not registered")
	}
	pb, err := src.Library().Resolve(ctx, source.ResolveRequest{Track: srcTrack, Quality: quality})
	return pb, srcTrack, err
}

func friendlyResolveError(err error) string {
	switch source.KindOf(err) {
	case source.KindLogin, source.KindAuthRequired:
		return "请先登录华为音乐账号"
	case source.KindPermission:
		return "账号暂无该曲目版权或会员权限"
	case source.KindNotFound, source.KindUnavailable:
		return "该曲目在音源不可用"
	default:
		return "音源连接失败"
	}
}

func (e *Engine) recordHistoryLocked(track music.Track) {
	filtered := make([]music.Track, 0, len(e.localHistory)+1)
	filtered = append(filtered, track)
	for _, item := range e.localHistory {
		if item.ID == track.ID {
			continue
		}
		filtered = append(filtered, item)
		if len(filtered) >= 200 {
			break
		}
	}
	e.localHistory = filtered
	_ = e.store.SaveHistory(filtered)
}

func lyricCacheKey(t music.Track) string {
	src := t.Source
	if src == "" {
		src = music.SourceHuawei
	}
	return string(src) + ":" + t.ID
}

func (e *Engine) loadCachedLyricsFor(t music.Track) {
	key := lyricCacheKey(t)
	offset := e.store.LyricOffset(key)
	var lines []lyrics.Line
	var srcLabel string
	if doc, err := e.store.LoadLyrics(key); err == nil {
		if len(doc.Lines) > 0 {
			lines = doc.Lines
		} else if doc.Text != "" {
			lines = lyrics.Parse(doc.Text)
		}
		srcLabel = doc.Source
	}
	e.mu.Lock()
	e.lyricTrackKey = key
	e.lyricOffset = offset
	e.lyricLines = lines
	e.lyricSource = srcLabel
	e.mu.Unlock()
}

func (e *Engine) loadLyricsAsync(gen uint64, uiTrack, sourceTrack music.Track, pb music.Playback) {
	key := lyricCacheKey(uiTrack)
	if doc, err := e.store.LoadLyrics(key); err == nil && (len(doc.Lines) > 0 || doc.Text != "") {
		lines := doc.Lines
		if len(lines) == 0 {
			lines = lyrics.Parse(doc.Text)
		}
		if len(lines) > 0 {
			e.applyLyrics(gen, key, lines, doc.Source)
			return
		}
	}

	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()

	var lines []lyrics.Line
	var rawText string
	var srcLabel string

	if src, ok := e.registry.Source(sourceTrack.Source); ok && src.Lyrics() != nil {
		if fetched, err := src.Lyrics().Lyrics(ctx, source.TrackRef{Source: sourceTrack.Source, ID: sourceTrack.ID}); err == nil && len(fetched) > 0 {
			lines = fetched
			srcLabel = "华为音乐逐字歌词"
		}
	}
	if len(lines) == 0 && pb.LyricText != "" {
		if parsed := lyrics.Parse(pb.LyricText); len(parsed) > 0 {
			lines = parsed
			rawText = pb.LyricText
			srcLabel = "华为音乐歌词"
		}
	}
	if len(lines) == 0 && pb.LyricURL != "" {
		if data, err := e.resClient.Bytes(ctx, pb.LyricURL, 512*1024); err == nil {
			if parsed := lyrics.Parse(string(data)); len(parsed) > 0 {
				lines = parsed
				rawText = string(data)
				srcLabel = "华为音乐歌词"
			}
		}
	}
	e.mu.RLock()
	allowFallback := e.settings.ThirdPartyLyrics
	dur := e.resolvedDuration
	e.mu.RUnlock()
	if len(lines) == 0 && allowFallback {
		if text, fbSource := lyrics.Fallback(ctx, lyrics.Query{Title: uiTrack.Title, Artist: uiTrack.ArtistText(), Duration: dur}); text != "" {
			if parsed := lyrics.Parse(text); len(parsed) > 0 {
				lines = parsed
				rawText = text
				srcLabel = fbSource
			}
		}
	}

	if len(lines) > 0 {
		_ = e.store.SaveLyrics(key, storage.LyricDocument{Text: rawText, Source: srcLabel, Lines: lines}, false)
		e.applyLyrics(gen, key, lines, srcLabel)
	}
}

func (e *Engine) applyLyrics(gen uint64, key string, lines []lyrics.Line, srcLabel string) {
	e.mu.Lock()
	if e.playbackGen != gen {
		e.mu.Unlock()
		return
	}
	e.lyricTrackKey = key
	e.lyricLines = lines
	e.lyricSource = srcLabel
	e.mu.Unlock()
	e.broadcastState()
}

// CanonicalToTrack converts a canonical library row into a playable UI track.
func CanonicalToTrack(row music.CanonicalTrack) music.Track {
	links := row.SortedLinks()
	var src music.SourceID = music.SourceHuawei
	var id string = row.ID
	if len(links) > 0 {
		src = links[0].Source
		id = links[0].TrackID
	}
	_ = id
	return music.Track{
		Source:    src,
		ID:        row.ID,
		Title:     row.Title,
		Artists:   append([]music.Artist(nil), row.Artists...),
		Album:     row.Album,
		CoverURL:  row.CoverURL,
		Duration:  row.Duration,
		Version:   row.Version,
		Collected: true,
	}
}

// RuntimePlatform returns a short platform descriptor for diagnostics.
func RuntimePlatform() string {
	return runtime.GOOS + "/" + runtime.GOARCH
}
