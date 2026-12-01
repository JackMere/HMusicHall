package main

import (
	"archive/zip"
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

func hmusicInstallerCommand(stdout, stderr io.Writer, _ []string) error {
	if nodePlatform() != "win32" {
		return fmt.Errorf("hmusic-installer is only supported on Windows")
	}
	root, err := repoRoot()
	if err != nil {
		return err
	}
	if err := buildHMusicPayload(root, stdout, stderr); err != nil {
		return err
	}

	output := filepath.Join(root, "out", "native", "hmusic", "win32-"+nodeArch())
	goBin := goBinary()

	// Build Uninstall.exe with the shared brand icon.
	uninstPkg := filepath.Join(root, "native", "cmd", "hmusic-uninstaller")
	if err := applyWindowsIconResource(root, goBin, uninstPkg, stdout, stderr); err != nil {
		return err
	}
	uninstallExe := filepath.Join(output, "Uninstall.exe")
	if err := runCommand(commandSpec{
		Dir:  filepath.Join(root, "native"),
		Name: goBin,
		Args: []string{"build", "-trimpath", "-ldflags=" + buildBinaryFlags("win32"), "-o", uninstallExe, "./cmd/hmusic-uninstaller"},
	}, stdout, stderr); err != nil {
		return fmt.Errorf("build Uninstall.exe: %w", err)
	}

	// Stage embedded payload.zip temporarily inside native/cmd/hmusic-installer.
	instPkg := filepath.Join(root, "native", "cmd", "hmusic-installer")
	payloadZip := filepath.Join(instPkg, "payload.zip")
	_ = os.Remove(payloadZip)
	defer func() { _ = os.Remove(payloadZip) }()

	hmusicExe := filepath.Join(output, "H音乐厅.exe")
	entries := []payloadZipEntry{
		{Src: hmusicExe, Name: "H音乐厅.exe"},
		{Src: uninstallExe, Name: "Uninstall.exe"},
		{Src: filepath.Join(root, "LICENSE"), Name: "LICENSE"},
		{Src: filepath.Join(root, "NOTICE"), Name: "NOTICE"},
		{Src: filepath.Join(root, "native", "cmd", "hmusic", "web", "kurocat", "LICENSE"), Name: "KUROCAT-MIT-LICENSE.txt"},
		{Src: filepath.Join(output, "icon.LICENSE.txt"), Name: "icon.LICENSE.txt"},
		{Src: filepath.Join(output, "THIRD_PARTY_NOTICES.txt"), Name: "THIRD_PARTY_NOTICES.txt"},
	}
	if err := buildInstallerPayloadZip(payloadZip, entries); err != nil {
		return fmt.Errorf("stage payload.zip: %w", err)
	}

	if err := applyWindowsIconResource(root, goBin, instPkg, stdout, stderr); err != nil {
		return err
	}
	setupExe := filepath.Join(output, "HMusicHall-Setup.exe")
	if err := runCommand(commandSpec{
		Dir:  filepath.Join(root, "native"),
		Name: goBin,
		Args: []string{"build", "-tags", "installerpayload", "-trimpath", "-ldflags=" + buildBinaryFlags("win32"), "-o", setupExe, "./cmd/hmusic-installer"},
	}, stdout, stderr); err != nil {
		return fmt.Errorf("build HMusicHall-Setup.exe: %w", err)
	}

	exeSum, err := sha256Hex(hmusicExe)
	if err != nil {
		return err
	}
	uninstSum, err := sha256Hex(uninstallExe)
	if err != nil {
		return err
	}
	setupSum, err := sha256Hex(setupExe)
	if err != nil {
		return err
	}
	sums := fmt.Sprintf("%s  %s\n%s  %s\n%s  %s\n",
		exeSum, filepath.Base(hmusicExe),
		uninstSum, filepath.Base(uninstallExe),
		setupSum, filepath.Base(setupExe),
	)
	if err := writeFile(filepath.Join(output, "SHA256SUMS"), []byte(sums), 0o644); err != nil {
		return err
	}
	if err := writeFile(setupExe+".sha256", []byte(fmt.Sprintf("%s  %s\n", setupSum, filepath.Base(setupExe))), 0o644); err != nil {
		return err
	}
	_, err = fmt.Fprintf(stdout, "Built H音乐厅 Windows installer: %s\n", setupExe)
	return err
}

type payloadZipEntry struct {
	Src  string
	Name string
}

func buildInstallerPayloadZip(dst string, entries []payloadZipEntry) error {
	f, err := os.Create(dst)
	if err != nil {
		return err
	}
	defer f.Close()

	zw := zip.NewWriter(f)
	for _, entry := range entries {
		src, err := os.Open(entry.Src)
		if err != nil {
			return fmt.Errorf("open %s: %w", entry.Src, err)
		}
		info, err := src.Stat()
		if err != nil {
			_ = src.Close()
			return err
		}
		hdr, err := zip.FileInfoHeader(info)
		if err != nil {
			_ = src.Close()
			return err
		}
		hdr.Name = entry.Name
		hdr.Method = zip.Deflate
		w, err := zw.CreateHeader(hdr)
		if err != nil {
			_ = src.Close()
			return err
		}
		if _, err := io.Copy(w, src); err != nil {
			_ = src.Close()
			return err
		}
		_ = src.Close()
	}
	return zw.Close()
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
		targetDir := filepath.Join(root, "native", "cmd", "hmusic")
		if err := applyWindowsIconResource(root, goBin, targetDir, stdout, stderr); err != nil {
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

func applyWindowsIconResource(root, goBin, targetPkgDir string, stdout, stderr io.Writer) error {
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
	target := filepath.Join(targetPkgDir, "icon_windows_"+runtime.GOARCH+".syso")
	if err := runCommand(commandSpec{
		Name: windres,
		Args: []string{"-O", "coff", "-i", rc, "-o", target},
	}, stdout, stderr); err != nil {
		return fmt.Errorf("Windows resources: %w", err)
	}
	return nil
}
