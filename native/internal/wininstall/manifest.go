package wininstall

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

const ManifestFileName = "install-manifest.json"

// InstallOptions controls how H音乐厅 is installed onto a Windows machine.
type InstallOptions struct {
	InstallDir              string
	CreateDesktopShortcut   bool
	CreateStartMenuShortcut bool
	RegisterUninstall       bool
}

// Manifest records installed paths so uninstallation and upgrades stay clean.
type Manifest struct {
	AppName         string `json:"appName"`
	Version         string `json:"version"`
	InstallDir      string `json:"installDir"`
	DataDir         string `json:"dataDir"`
	InstalledAt     string `json:"installedAt"`
	DesktopShortcut string `json:"desktopShortcut,omitempty"`
	StartMenuDir    string `json:"startMenuDir,omitempty"`
}

// InstalledPayloadFiles lists files owned by the installer/uninstaller at root.
var InstalledPayloadFiles = []string{
	"H音乐厅.exe",
	"LICENSE",
	"NOTICE",
	"KUROCAT-MIT-LICENSE.txt",
	"icon.LICENSE.txt",
	"THIRD_PARTY_NOTICES.txt",
	ManifestFileName,
}

// ValidateInstallDir normalizes dir, rejects unsafe root or Windows system
// folders, and verifies write permission before installation begins.
func ValidateInstallDir(dir string) (string, error) {
	trimmed := strings.TrimSpace(dir)
	if trimmed == "" {
		return "", errors.New("安装目录不能为空")
	}
	abs, err := filepath.Abs(trimmed)
	if err != nil {
		return "", fmt.Errorf("无效的安装目录：%w", err)
	}
	clean := filepath.Clean(abs)

	// Reject filesystem or drive roots (e.g. "/", "C:\", "D:\").
	vol := filepath.VolumeName(clean)
	rest := strings.TrimPrefix(clean, vol)
	if rest == "" || rest == string(filepath.Separator) || rest == "/" {
		return "", errors.New("不能直接安装到磁盘根目录，请选择或新建子文件夹（例如 D:\\HMusicHall）")
	}

	if runtime.GOOS == "windows" {
		lower := strings.ToLower(clean)
		for _, envKey := range []string{"WINDIR", "SystemRoot"} {
			if sysDir := strings.TrimSpace(os.Getenv(envKey)); sysDir != "" {
				sysLower := strings.ToLower(filepath.Clean(sysDir))
				if lower == sysLower || strings.HasPrefix(lower, sysLower+string(filepath.Separator)) {
					return "", errors.New("不能安装到 Windows 系统目录，请选择其他路径")
				}
			}
		}
	}

	if err := checkWritableAncestor(clean); err != nil {
		return "", fmt.Errorf("所选安装目录没有写入权限，请更换为有权限的目录（如 D:\\HMusicHall 或用户目录）：%w", err)
	}
	return clean, nil
}

func checkWritableAncestor(target string) error {
	cur := target
	for {
		info, err := os.Stat(cur)
		if err == nil {
			if !info.IsDir() {
				return errors.New("目标路径已存在同名文件，请选择文件夹")
			}
			probe, err := os.CreateTemp(cur, ".hmusic-write-check-*")
			if err != nil {
				return err
			}
			name := probe.Name()
			_ = probe.Close()
			_ = os.Remove(name)
			return nil
		}
		parent := filepath.Dir(cur)
		if parent == cur {
			return err
		}
		cur = parent
	}
}

// ExtractPayload unpacks zipBytes into installDir, creates <installDir>/data,
// and never overwrites existing entries inside data/.
func ExtractPayload(zipBytes []byte, installDir string, onProgress func(pct int, msg string)) error {
	if len(zipBytes) == 0 {
		return errors.New("安装包载荷为空")
	}
	if err := os.MkdirAll(installDir, 0o755); err != nil {
		return fmt.Errorf("创建安装目录失败：%w", err)
	}
	dataDir := filepath.Join(installDir, "data")
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return fmt.Errorf("创建本地数据目录失败：%w", err)
	}

	zr, err := zip.NewReader(bytes.NewReader(zipBytes), int64(len(zipBytes)))
	if err != nil {
		return fmt.Errorf("解析安装包载荷失败：%w", err)
	}

	total := len(zr.File)
	for i, f := range zr.File {
		rel := filepath.FromSlash(strings.TrimSpace(f.Name))
		rel = strings.TrimLeft(rel, string(filepath.Separator))
		if rel == "" || rel == "." {
			continue
		}
		cleanRel := filepath.Clean(rel)
		if cleanRel == ".." || strings.HasPrefix(cleanRel, ".."+string(filepath.Separator)) || filepath.IsAbs(cleanRel) {
			return fmt.Errorf("非法安装包路径：%s", f.Name)
		}
		// Never overwrite user data on upgrade/reinstall.
		lowerRel := strings.ToLower(cleanRel)
		if lowerRel == "data" || strings.HasPrefix(lowerRel, "data"+string(filepath.Separator)) {
			continue
		}

		dst := filepath.Join(installDir, cleanRel)
		if f.FileInfo().IsDir() {
			if err := os.MkdirAll(dst, 0o755); err != nil {
				return err
			}
			continue
		}
		if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
			return err
		}
		if err := extractSingleFileAtomically(f, dst); err != nil {
			return err
		}
		if onProgress != nil && total > 0 {
			pct := 10 + (75*(i+1))/total
			onProgress(pct, "正在释放文件："+filepath.Base(cleanRel))
		}
	}
	return nil
}

func extractSingleFileAtomically(f *zip.File, dst string) error {
	rc, err := f.Open()
	if err != nil {
		return fmt.Errorf("读取 %s 失败：%w", f.Name, err)
	}
	defer rc.Close()

	dir := filepath.Dir(dst)
	tmp, err := os.CreateTemp(dir, ".install-tmp-*")
	if err != nil {
		return fmt.Errorf("创建临时文件失败：%w", err)
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()

	if _, err := io.Copy(tmp, rc); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("写入 %s 失败：%w", dst, err)
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	mode := f.Mode()
	if mode == 0 {
		mode = 0o644
	}
	_ = os.Chmod(tmpPath, mode)

	if err := os.Rename(tmpPath, dst); err != nil {
		return fmt.Errorf("替换文件 %s 失败（请确认程序未在运行中）：%w", filepath.Base(dst), err)
	}
	cleanup = false
	return nil
}

// SaveManifest persists manifest as <installDir>/install-manifest.json.
func SaveManifest(m Manifest) error {
	if m.InstalledAt == "" {
		m.InstalledAt = time.Now().Format(time.RFC3339)
	}
	data, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return err
	}
	path := filepath.Join(m.InstallDir, ManifestFileName)
	return os.WriteFile(path, data, 0o644)
}

// LoadManifest reads <installDir>/install-manifest.json if present.
func LoadManifest(installDir string) (Manifest, error) {
	var m Manifest
	raw, err := os.ReadFile(filepath.Join(installDir, ManifestFileName))
	if err != nil {
		return m, err
	}
	if err := json.Unmarshal(raw, &m); err != nil {
		return m, err
	}
	return m, nil
}
