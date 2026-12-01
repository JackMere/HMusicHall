//go:build !windows

package main

import (
	"fmt"
	"os"
	"os/signal"
	"syscall"
)

func runWindow(baseURL, _ string, _ *Engine, _ *Server) error {
	fmt.Println("H音乐厅 local UI server running at", baseURL)
	ch := make(chan os.Signal, 1)
	signal.Notify(ch, syscall.SIGINT, syscall.SIGTERM)
	<-ch
	return nil
}

func showFatalError(_, _ string) {}

func openFolderInExplorer(_ string) error { return nil }
