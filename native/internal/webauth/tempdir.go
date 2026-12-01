package webauth

import (
	"os"
	"strings"
	"sync"
)

var (
	tempDirMu sync.RWMutex
	tempDir   string
)

// SetTempDir overrides the base directory used for temporary WebView2 / Chromium
// authorization profiles. Passing an empty string reverts to the OS temp dir.
func SetTempDir(dir string) {
	tempDirMu.Lock()
	tempDir = strings.TrimSpace(dir)
	tempDirMu.Unlock()
}

func tempBaseDir() string {
	tempDirMu.RLock()
	dir := tempDir
	tempDirMu.RUnlock()
	return dir
}

func makeTempAuthDir(prefix string) (string, error) {
	base := tempBaseDir()
	if base != "" {
		if err := os.MkdirAll(base, 0o700); err != nil {
			return "", err
		}
	}
	return os.MkdirTemp(base, prefix)
}
