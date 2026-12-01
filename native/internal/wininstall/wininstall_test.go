package wininstall

import (
	"archive/zip"
	"bytes"
	"os"
	"path/filepath"
	"testing"
)

func buildTestPayloadZip(t *testing.T, files map[string]string) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for name, content := range files {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatalf("zip create %s: %v", name, err)
		}
		if _, err := w.Write([]byte(content)); err != nil {
			t.Fatalf("zip write %s: %v", name, err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatalf("zip close: %v", err)
	}
	return buf.Bytes()
}

func TestValidateInstallDir(t *testing.T) {
	if _, err := ValidateInstallDir(""); err == nil {
		t.Fatal("expected error for empty path")
	}
	vol := filepath.VolumeName(t.TempDir())
	root := vol + string(filepath.Separator)
	if _, err := ValidateInstallDir(root); err == nil {
		t.Fatalf("expected error for root dir %q", root)
	}

	target := filepath.Join(t.TempDir(), "CustomHall", "App")
	got, err := ValidateInstallDir(target)
	if err != nil {
		t.Fatalf("ValidateInstallDir(%q): %v", target, err)
	}
	if got != filepath.Clean(target) {
		t.Fatalf("got %q, want %q", got, target)
	}
}

func TestExtractPayloadUpgradePreservesUserData(t *testing.T) {
	installDir := filepath.Join(t.TempDir(), "HMusicHall")
	dataDir := filepath.Join(installDir, "data")
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		t.Fatal(err)
	}
	settingsPath := filepath.Join(dataDir, "settings.json")
	if err := os.WriteFile(settingsPath, []byte(`{"volume":0.42}`), 0o600); err != nil {
		t.Fatal(err)
	}

	zipBytes := buildTestPayloadZip(t, map[string]string{
		"H音乐厅.exe":          "new-exe-bytes",
		"Uninstall.exe":      "uninstall-bytes",
		"LICENSE":            "agpl-text",
		"data/settings.json": `{"volume":0.99}`,
	})

	if err := ExtractPayload(zipBytes, installDir, nil); err != nil {
		t.Fatalf("ExtractPayload: %v", err)
	}

	gotExe, err := os.ReadFile(filepath.Join(installDir, "H音乐厅.exe"))
	if err != nil || string(gotExe) != "new-exe-bytes" {
		t.Fatalf("exe = %q, err = %v", gotExe, err)
	}
	gotSettings, err := os.ReadFile(settingsPath)
	if err != nil || string(gotSettings) != `{"volume":0.42}` {
		t.Fatalf("existing user data overwritten: %q (err=%v)", gotSettings, err)
	}
}

func TestManifestRoundTripAndUninstall(t *testing.T) {
	installDir := filepath.Join(t.TempDir(), "HMusicHall")
	zipBytes := buildTestPayloadZip(t, map[string]string{
		"H音乐厅.exe":     "exe",
		"Uninstall.exe": "uninst",
		"LICENSE":       "license",
		"NOTICE":        "notice",
	})

	m, err := Install(zipBytes, InstallOptions{
		InstallDir: installDir,
	}, nil)
	if err != nil {
		t.Fatalf("Install: %v", err)
	}
	if _, err := os.Stat(filepath.Join(installDir, "data")); err != nil {
		t.Fatalf("expected data dir created: %v", err)
	}
	loaded, err := LoadManifest(installDir)
	if err != nil || loaded.DataDir != m.DataDir {
		t.Fatalf("LoadManifest = %+v, err=%v", loaded, err)
	}

	// Uninstall keeping data.
	userFile := filepath.Join(installDir, "data", "library.sqlite3")
	if err := os.WriteFile(userFile, []byte("sqlite"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := Uninstall(installDir, false, false); err != nil {
		t.Fatalf("Uninstall keep data: %v", err)
	}
	if _, err := os.Stat(filepath.Join(installDir, "H音乐厅.exe")); !os.IsNotExist(err) {
		t.Fatalf("expected exe removed")
	}
	if _, err := os.Stat(userFile); err != nil {
		t.Fatalf("expected user data preserved when removeData=false: %v", err)
	}

	// Uninstall deleting data.
	if err := Uninstall(installDir, true, false); err != nil {
		t.Fatalf("Uninstall remove data: %v", err)
	}
	if _, err := os.Stat(filepath.Join(installDir, "data")); !os.IsNotExist(err) {
		t.Fatalf("expected data dir removed when removeData=true")
	}
}
