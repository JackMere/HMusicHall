package main

import (
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

func hmusicCommand(stdout, stderr io.Writer, _ []string) error {
	root, err := repoRoot()
	if err != nil {
		return err
	}
	return buildHMusicPayload(root, stdout, stderr)
}

func buildHMusicPayload(root string, stdout, stderr io.Writer) error {
	platform := nodePlatform()
	output := filepath.Join(root, "out", "native", "hmusic", platform+"-"+nodeArch())
	if err := os.MkdirAll(output, 0o755); err != nil {
		return err
	}
	exeName := "hmusic"
	if platform == "win32" {
		exeName = "H音乐厅.exe"
	}
	binary := filepath.Join(output, exeName)
	goBin := goBinary()

	if platform == "win32" {
		if err := applyHMusicWindowsResources(root, goBin, stdout, stderr); err != nil {
			return err
		}
	}

	if err := runCommand(commandSpec{
		Dir:  filepath.Join(root, "native"),
		Name: goBin,
		Args: []string{"build", "-trimpath", "-ldflags=" + buildBinaryFlags(platform), "-o", binary, "./cmd/hmusic"},
	}, stdout, stderr); err != nil {
		return err
	}
	if err := copyFile(filepath.Join(root, "LICENSE"), filepath.Join(output, "LICENSE")); err != nil {
		return err
	}
	if err := writeNotices(root, filepath.Join(output, "THIRD_PARTY_NOTICES.txt"), goBin); err != nil {
		return err
	}
	if err := copyFile(filepath.Join(root, "build", "icon.LICENSE.txt"), filepath.Join(output, "icon.LICENSE.txt")); err != nil {
		return err
	}
	if err := writeFile(filepath.Join(output, "NOTICE.txt"), []byte(noticeText(false)), 0o644); err != nil {
		return err
	}
	digest, err := sha256Hex(binary)
	if err != nil {
		return err
	}
	sums := digest + "  " + filepath.Base(binary) + "\n"
	if err := writeFile(filepath.Join(output, "SHA256SUMS"), []byte(sums), 0o644); err != nil {
		return err
	}
	_, err = fmt.Fprintf(stdout, "Built H音乐厅 native binary: %s\n", binary)
	return err
}

func applyHMusicWindowsResources(root, goBin string, stdout, stderr io.Writer) error {
	assets := filepath.Join(root, "out", "native", "windows-resources")
	if err := os.MkdirAll(assets, 0o755); err != nil {
		return err
	}
	icon := filepath.Join(root, "build", "icon.png")
	ico := filepath.Join(assets, "app.ico")
	if err := runCommand(commandSpec{
		Dir:  filepath.Join(root, "native"),
		Name: goBin,
		Args: []string{"run", "./tools/windows-icon", icon, ico},
	}, stdout, stderr); err != nil {
		return fmt.Errorf("Windows icon: %w", err)
	}
	rc := filepath.Join(assets, "app.rc")
	line := "1 ICON \"" + strings.ReplaceAll(ico, "\\", "/") + "\"\n"
	if err := writeFile(rc, []byte(line), 0o644); err != nil {
		return err
	}
	windres := os.Getenv("HWMUSIC_WINDRES")
	if windres == "" {
		if cc := os.Getenv("CC"); cc != "" {
			windres = filepath.Join(filepath.Dir(cc), "windres.exe")
		} else {
			windres = "windres"
		}
	}
	target := filepath.Join(root, "native", "cmd", "hmusic", "icon_windows_"+runtime.GOARCH+".syso")
	if err := runCommand(commandSpec{
		Name: windres,
		Args: []string{"-O", "coff", "-i", rc, "-o", target},
	}, stdout, stderr); err != nil {
		return fmt.Errorf("Windows resources: %w", err)
	}
	return nil
}
