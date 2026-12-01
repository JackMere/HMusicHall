//go:build windows

package wininstall

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	"unsafe"

	"github.com/go-ole/go-ole"
	"github.com/go-ole/go-ole/oleutil"
	"golang.org/x/sys/windows/registry"
	"tinglan/native/internal/appmeta"
)

const (
	driveFixed            = 3
	bifReturnOnlyFSDirs   = 0x00000001
	bifNewDialogStyle     = 0x00000040
	uninstallRegistryKey  = `Software\Microsoft\Windows\CurrentVersion\Uninstall\HMusicHall`
	createNoWindow        = 0x08000000
	detachedProcess       = 0x00000008
)

var (
	kernel32DLL              = syscall.NewLazyDLL("kernel32.dll")
	shell32DLL               = syscall.NewLazyDLL("shell32.dll")
	ole32DLL                 = syscall.NewLazyDLL("ole32.dll")
	procGetDriveTypeW        = kernel32DLL.NewProc("GetDriveTypeW")
	procSHBrowseForFolderW   = shell32DLL.NewProc("SHBrowseForFolderW")
	procSHGetPathFromIDListW = shell32DLL.NewProc("SHGetPathFromIDListW")
	procCoTaskMemFree        = ole32DLL.NewProc("CoTaskMemFree")
)

type browseInfoW struct {
	hwndOwner      uintptr
	pidlRoot       uintptr
	pszDisplayName *uint16
	lpszTitle      *uint16
	ulFlags        uint32
	lpfn           uintptr
	lParam         uintptr
	iImage         int32
}

// DefaultInstallDir returns D:\HMusicHall when D: is a fixed local drive,
// otherwise %USERPROFILE%\HMusicHall.
func DefaultInstallDir() string {
	dRoot, _ := syscall.UTF16PtrFromString(`D:\`)
	r, _, _ := procGetDriveTypeW.Call(uintptr(unsafe.Pointer(dRoot)))
	if r == driveFixed {
		return `D:\HMusicHall`
	}
	home, err := os.UserHomeDir()
	if err == nil && strings.TrimSpace(home) != "" {
		return filepath.Join(home, "HMusicHall")
	}
	return `C:\HMusicHall`
}

// BrowseFolderDialog shows a standard Windows folder picker dialog.
func BrowseFolderDialog(ownerHWND uintptr, title string) (string, bool) {
	_ = ole.CoInitializeEx(0, ole.COINIT_APARTMENTTHREADED)
	defer ole.CoUninitialize()

	titlePtr, _ := syscall.UTF16PtrFromString(title)
	display := make([]uint16, syscall.MAX_PATH)
	bi := browseInfoW{
		hwndOwner:      ownerHWND,
		pszDisplayName: &display[0],
		lpszTitle:      titlePtr,
		ulFlags:        bifReturnOnlyFSDirs | bifNewDialogStyle,
	}
	pidl, _, _ := procSHBrowseForFolderW.Call(uintptr(unsafe.Pointer(&bi)))
	if pidl == 0 {
		return "", false
	}
	defer procCoTaskMemFree.Call(pidl)

	out := make([]uint16, syscall.MAX_PATH*2)
	ok, _, _ := procSHGetPathFromIDListW.Call(pidl, uintptr(unsafe.Pointer(&out[0])))
	if ok == 0 {
		return "", false
	}
	return syscall.UTF16ToString(out), true
}

// CreateShortcut creates a Windows .lnk shortcut via WScript.Shell COM.
func CreateShortcut(lnkPath, targetPath, workDir, iconLocation, description string) error {
	if err := os.MkdirAll(filepath.Dir(lnkPath), 0o755); err != nil {
		return err
	}
	_ = ole.CoInitializeEx(0, ole.COINIT_APARTMENTTHREADED)
	defer ole.CoUninitialize()

	shellObj, err := oleutil.CreateObject("WScript.Shell")
	if err != nil {
		return fmt.Errorf("WScript.Shell 不可用：%w", err)
	}
	defer shellObj.Release()

	shellDisp, err := shellObj.QueryInterface(ole.IID_IDispatch)
	if err != nil {
		return err
	}
	defer shellDisp.Release()

	scVar, err := oleutil.CallMethod(shellDisp, "CreateShortcut", lnkPath)
	if err != nil {
		return err
	}
	defer scVar.Clear()

	scDisp := scVar.ToIDispatch()
	if _, err := oleutil.PutProperty(scDisp, "TargetPath", targetPath); err != nil {
		return err
	}
	if workDir != "" {
		_, _ = oleutil.PutProperty(scDisp, "WorkingDirectory", workDir)
	}
	if iconLocation != "" {
		_, _ = oleutil.PutProperty(scDisp, "IconLocation", iconLocation)
	}
	if description != "" {
		_, _ = oleutil.PutProperty(scDisp, "Description", description)
	}
	_, err = oleutil.CallMethod(scDisp, "Save")
	return err
}

// WriteUninstallRegistry registers H音乐厅 in Windows Apps & Features (HKCU).
func WriteUninstallRegistry(m Manifest, estimatedKB uint32) error {
	k, _, err := registry.CreateKey(registry.CURRENT_USER, uninstallRegistryKey, registry.SET_VALUE)
	if err != nil {
		return err
	}
	defer k.Close()

	exePath := filepath.Join(m.InstallDir, "H音乐厅.exe")
	uninstallExe := filepath.Join(m.InstallDir, "Uninstall.exe")

	_ = k.SetStringValue("DisplayName", appmeta.DisplayName)
	_ = k.SetStringValue("DisplayVersion", m.Version)
	_ = k.SetStringValue("Publisher", "HMusicHall")
	_ = k.SetStringValue("InstallLocation", m.InstallDir)
	_ = k.SetStringValue("DisplayIcon", exePath+",0")
	_ = k.SetStringValue("UninstallString", `"`+uninstallExe+`"`)
	_ = k.SetStringValue("QuietUninstallString", `"`+uninstallExe+`" --silent`)
	_ = k.SetDWordValue("NoModify", 1)
	_ = k.SetDWordValue("NoRepair", 1)
	if estimatedKB > 0 {
		_ = k.SetDWordValue("EstimatedSize", estimatedKB)
	}
	return nil
}

// DeleteUninstallRegistry removes the HKCU uninstall registration.
func DeleteUninstallRegistry() error {
	err := registry.DeleteKey(registry.CURRENT_USER, uninstallRegistryKey)
	if err == registry.ErrNotExist {
		return nil
	}
	return err
}

func userDesktopDir() string {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return ""
	}
	return filepath.Join(home, "Desktop")
}

func userStartMenuProgramsDir() string {
	appData := strings.TrimSpace(os.Getenv("APPDATA"))
	if appData == "" {
		return ""
	}
	return filepath.Join(appData, "Microsoft", "Windows", "Start Menu", "Programs")
}

// Install extracts the payload to opts.InstallDir, creates <InstallDir>\data,
// saves install-manifest.json, creates requested shortcuts, and registers uninstall.
func Install(zipBytes []byte, opts InstallOptions, onProgress func(int, string)) (Manifest, error) {
	if onProgress != nil {
		onProgress(5, "正在校验安装目录...")
	}
	installDir, err := ValidateInstallDir(opts.InstallDir)
	if err != nil {
		return Manifest{}, err
	}
	if err := ExtractPayload(zipBytes, installDir, onProgress); err != nil {
		return Manifest{}, err
	}

	m := Manifest{
		AppName:     appmeta.DisplayName,
		Version:     appmeta.Version,
		InstallDir:  installDir,
		DataDir:     filepath.Join(installDir, "data"),
		InstalledAt: time.Now().Format(time.RFC3339),
	}

	exePath := filepath.Join(installDir, "H音乐厅.exe")
	uninstallPath := filepath.Join(installDir, "Uninstall.exe")

	if opts.CreateDesktopShortcut {
		if onProgress != nil {
			onProgress(88, "正在创建桌面快捷方式...")
		}
		if desktop := userDesktopDir(); desktop != "" {
			lnk := filepath.Join(desktop, appmeta.DisplayName+".lnk")
			if err := CreateShortcut(lnk, exePath, installDir, exePath+",0", "H音乐厅 · 桌面音乐播放器"); err == nil {
				m.DesktopShortcut = lnk
			}
		}
	}

	if opts.CreateStartMenuShortcut {
		if onProgress != nil {
			onProgress(92, "正在创建开始菜单快捷方式...")
		}
		if programs := userStartMenuProgramsDir(); programs != "" {
			smDir := filepath.Join(programs, appmeta.DisplayName)
			appLnk := filepath.Join(smDir, appmeta.DisplayName+".lnk")
			uninstLnk := filepath.Join(smDir, "卸载 "+appmeta.DisplayName+".lnk")
			if err := CreateShortcut(appLnk, exePath, installDir, exePath+",0", "启动 H音乐厅"); err == nil {
				_ = CreateShortcut(uninstLnk, uninstallPath, installDir, uninstallPath+",0", "卸载 H音乐厅")
				m.StartMenuDir = smDir
			}
		}
	}

	if err := SaveManifest(m); err != nil {
		return m, fmt.Errorf("写入安装清单失败：%w", err)
	}

	if opts.RegisterUninstall {
		if onProgress != nil {
			onProgress(96, "正在写入卸载信息...")
		}
		var kb uint32 = 16000
		if info, err := os.Stat(exePath); err == nil {
			kb = uint32((info.Size() / 1024) + 1024)
		}
		_ = WriteUninstallRegistry(m, kb)
	}

	if onProgress != nil {
		onProgress(100, "安装完成")
	}
	return m, nil
}

// Uninstall removes installed program files, shortcuts, HKCU registration,
// optionally <installDir>\data, and optionally schedules Uninstall.exe self-deletion.
func Uninstall(installDir string, removeData bool, selfDelete bool) error {
	cleanDir := filepath.Clean(installDir)
	m, _ := LoadManifest(cleanDir)

	if m.DesktopShortcut != "" {
		_ = os.Remove(m.DesktopShortcut)
	} else if desktop := userDesktopDir(); desktop != "" {
		_ = os.Remove(filepath.Join(desktop, appmeta.DisplayName+".lnk"))
	}

	if m.StartMenuDir != "" {
		_ = os.RemoveAll(m.StartMenuDir)
	} else if programs := userStartMenuProgramsDir(); programs != "" {
		_ = os.RemoveAll(filepath.Join(programs, appmeta.DisplayName))
	}

	_ = DeleteUninstallRegistry()

	for _, name := range InstalledPayloadFiles {
		_ = os.Remove(filepath.Join(cleanDir, name))
	}

	if removeData {
		dataDir := m.DataDir
		if dataDir == "" {
			dataDir = filepath.Join(cleanDir, "data")
		}
		_ = os.RemoveAll(dataDir)
	}

	if selfDelete {
		uninstallExe := filepath.Join(cleanDir, "Uninstall.exe")
		script := fmt.Sprintf(`ping 127.0.0.1 -n 2 >NUL & del /F /Q "%s" & rmdir "%s"`, uninstallExe, cleanDir)
		cmd := exec.Command("cmd.exe", "/C", script)
		cmd.SysProcAttr = &syscall.SysProcAttr{
			HideWindow:    true,
			CreationFlags: createNoWindow | detachedProcess,
		}
		_ = cmd.Start()
	} else {
		_ = os.Remove(filepath.Join(cleanDir, "Uninstall.exe"))
		_ = os.Remove(cleanDir)
	}
	return nil
}
