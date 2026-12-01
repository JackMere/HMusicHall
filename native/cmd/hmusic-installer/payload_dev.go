//go:build !installerpayload

package main

import (
	"errors"
	"os"
)

func resolvePayloadBytes(path string) ([]byte, error) {
	if path == "" {
		return nil, errors.New("installer built without embedded payload.zip; build via `tinglan-tool hmusic-installer` or pass --payload-zip")
	}
	return os.ReadFile(path)
}
