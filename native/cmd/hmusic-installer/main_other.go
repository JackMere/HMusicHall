//go:build !windows

package main

import (
	"fmt"
	"os"
)

func main() {
	fmt.Fprintln(os.Stderr, "HMusicHall Installer only supports Windows.")
	os.Exit(1)
}
