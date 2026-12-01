package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"tinglan/native/internal/audio"
)

func TestServerAuthAndEndpoints(t *testing.T) {
	profile := t.TempDir()
	engine, err := NewEngine(profile, false)
	if err != nil {
		t.Fatalf("NewEngine: %v", err)
	}
	defer engine.Close()

	srv, err := NewServer(engine, "127.0.0.1:0")
	if err != nil {
		t.Fatalf("NewServer: %v", err)
	}
	defer srv.Close()

	// Unauthenticated API call must be rejected.
	resp, err := http.Get(srv.BaseURL() + "/api/bootstrap")
	if err != nil {
		t.Fatalf("GET /api/bootstrap: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("unauthenticated status = %d, want 401", resp.StatusCode)
	}

	// Authenticated bootstrap returns app identity and presets.
	req, _ := http.NewRequest(http.MethodGet, srv.BaseURL()+"/api/bootstrap", nil)
	req.Header.Set("X-HMusic-Token", srv.Token())
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("auth bootstrap: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("bootstrap status = %d, want 200", resp.StatusCode)
	}
	var snap EngineSnapshot
	if err := json.NewDecoder(resp.Body).Decode(&snap); err != nil {
		t.Fatalf("decode bootstrap: %v", err)
	}
	if snap.AppName != "H音乐厅" {
		t.Fatalf("AppName = %q, want H音乐厅", snap.AppName)
	}
	if snap.DataDir != profile {
		t.Fatalf("snap.DataDir = %q, want %q", snap.DataDir, profile)
	}
	if len(snap.EQPresets) < 8 {
		t.Fatalf("EQPresets len = %d, want >= 8", len(snap.EQPresets))
	}

	// Update EQ and verify persistence in snapshot.
	eqBody, _ := json.Marshal(audio.EQConfig{
		Enabled: true,
		Preset:  "rock",
		Gains:   audio.EQPresets()["rock"],
	})
	eqReq, _ := http.NewRequest(http.MethodPost, srv.BaseURL()+"/api/playback/eq", bytes.NewReader(eqBody))
	eqReq.Header.Set("X-HMusic-Token", srv.Token())
	eqResp, err := http.DefaultClient.Do(eqReq)
	if err != nil {
		t.Fatalf("POST eq: %v", err)
	}
	eqResp.Body.Close()
	if eqResp.StatusCode != http.StatusOK {
		t.Fatalf("POST eq status = %d", eqResp.StatusCode)
	}
	if got := engine.Snapshot().EQ; !got.Enabled || got.Preset != "rock" {
		t.Fatalf("EQ snapshot = %+v", got)
	}

	// Create local playlist and list playlists.
	plBody := []byte(`{"name":"深夜测试歌单","description":"测试描述"}`)
	plReq, _ := http.NewRequest(http.MethodPost, srv.BaseURL()+"/api/playlists", bytes.NewReader(plBody))
	plReq.Header.Set("X-HMusic-Token", srv.Token())
	plResp, err := http.DefaultClient.Do(plReq)
	if err != nil {
		t.Fatalf("POST playlists: %v", err)
	}
	plResp.Body.Close()
	if plResp.StatusCode != http.StatusOK {
		t.Fatalf("POST playlists status = %d", plResp.StatusCode)
	}

	// Toggle mini mode and restore normal mode.
	miniReq, _ := http.NewRequest(http.MethodPost, srv.BaseURL()+"/api/window/mini", bytes.NewReader([]byte(`{"mini":true}`)))
	miniReq.Header.Set("X-HMusic-Token", srv.Token())
	miniResp, err := http.DefaultClient.Do(miniReq)
	if err != nil {
		t.Fatalf("POST mini: %v", err)
	}
	miniResp.Body.Close()
	if miniResp.StatusCode != http.StatusOK || !engine.Snapshot().MiniMode {
		t.Fatalf("expected MiniMode=true, got %v (status %d)", engine.Snapshot().MiniMode, miniResp.StatusCode)
	}

	normReq, _ := http.NewRequest(http.MethodPost, srv.BaseURL()+"/api/window/normal", nil)
	normReq.Header.Set("X-HMusic-Token", srv.Token())
	normResp, err := http.DefaultClient.Do(normReq)
	if err != nil {
		t.Fatalf("POST normal: %v", err)
	}
	normResp.Body.Close()
	if engine.Snapshot().MiniMode {
		t.Fatal("expected MiniMode=false after /api/window/normal")
	}

	// Toggle desktop pet window and close it.
	petReq, _ := http.NewRequest(http.MethodPost, srv.BaseURL()+"/api/window/pet", bytes.NewReader([]byte(`{"open":true}`)))
	petReq.Header.Set("X-HMusic-Token", srv.Token())
	petResp, err := http.DefaultClient.Do(petReq)
	if err != nil {
		t.Fatalf("POST pet: %v", err)
	}
	petResp.Body.Close()
	if petResp.StatusCode != http.StatusOK || !engine.Snapshot().PetOpen {
		t.Fatalf("expected PetOpen=true, got %v (status %d)", engine.Snapshot().PetOpen, petResp.StatusCode)
	}

	petCloseReq, _ := http.NewRequest(http.MethodPost, srv.BaseURL()+"/api/window/pet-close", nil)
	petCloseReq.Header.Set("X-HMusic-Token", srv.Token())
	petCloseResp, err := http.DefaultClient.Do(petCloseReq)
	if err != nil {
		t.Fatalf("POST pet-close: %v", err)
	}
	petCloseResp.Body.Close()
	if petCloseResp.StatusCode != http.StatusOK || engine.Snapshot().PetOpen {
		t.Fatalf("expected PetOpen=false after /api/window/pet-close, got %v", engine.Snapshot().PetOpen)
	}

	// Update closeToTray setting.
	setReq, _ := http.NewRequest(http.MethodPost, srv.BaseURL()+"/api/settings", bytes.NewReader([]byte(`{"closeToTray":false}`)))
	setReq.Header.Set("X-HMusic-Token", srv.Token())
	setResp, err := http.DefaultClient.Do(setReq)
	if err != nil {
		t.Fatalf("POST settings: %v", err)
	}
	setResp.Body.Close()
	if engine.CloseToTray() {
		t.Fatal("expected CloseToTray=false after update")
	}
}

func TestDefaultProfileDirLivesNextToExecutable(t *testing.T) {
	exe, err := os.Executable()
	if err != nil {
		t.Fatalf("os.Executable: %v", err)
	}
	if resolved, err := filepath.EvalSymlinks(exe); err == nil && resolved != "" {
		exe = resolved
	}
	want := filepath.Join(filepath.Dir(exe), "data")

	got, err := defaultProfileDir()
	if err != nil {
		t.Fatalf("defaultProfileDir: %v", err)
	}
	if got != want {
		t.Fatalf("defaultProfileDir = %q, want %q", got, want)
	}
	if cfgDir, err := os.UserConfigDir(); err == nil && cfgDir != "" {
		cleanCfg := strings.ToLower(filepath.Clean(cfgDir)) + string(filepath.Separator)
		if strings.HasPrefix(strings.ToLower(got), cleanCfg) {
			t.Fatalf("defaultProfileDir %q must not live inside UserConfigDir %q", got, cfgDir)
		}
	}
}
