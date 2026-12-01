//go:build !windows

package wininstall

import (
	"errors"
	"os"
	"path/filepath"
)

func DefaultInstallDir() string {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return "./HMusicHall"
	}
	return filepath.Join(home, "HMusicHall")
}

func BrowseFolderDialog(_ uintptr, _ string) (string, bool) {
	return "", false
}

func CreateShortcut(_, _, _, _, _ string) error {
	return errors.New("shortcuts only supported on Windows")
}

func WriteUninstallRegistry(_ Manifest, _ uint32) error { return nil }
func DeleteUninstallRegistry() error                    { return nil }

func Install(zipBytes []byte, opts InstallOptions, onProgress func(int, string)) (Manifest, error) {
	clean, err := ValidateInstallDir(opts.InstallDir)
	if err != nil {
		return Manifest{}, err
	}
	if err := ExtractPayload(zipBytes, clean, onProgress); err != nil {
		return Manifest{}, err
	}
	m := Manifest{
		AppName:    "H音乐厅",
		InstallDir: clean,
		DataDir:    filepath.Join(clean, "data"),
	}
	_ = SaveManifest(m)
	return m, nil
}

func Uninstall(installDir string, removeData bool, _ bool) error {
	clean := filepath.Clean(installDir)
	for _, name := range InstalledPayloadFiles {
		_ = os.Remove(filepath.Join(clean, name))
	}
	_ = os.Remove(filepath.Join(clean, "Uninstall.exe"))
	if removeData {
		_ = os.RemoveAll(filepath.Join(clean, "data"))
	}
	_ = os.Remove(clean)
	return nil
}
