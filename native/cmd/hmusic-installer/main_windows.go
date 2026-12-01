//go:build windows

package main

import (
	"flag"
	"log"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"unsafe"

	"tinglan/native/internal/wininstall"
)

const (
	idDirEdit      = 101
	idBrowseBtn    = 102
	idDataPreview  = 103
	idDesktopChk   = 104
	idStartMenuChk = 105
	idLaunchChk    = 106
	idProgressBar  = 107
	idStatusLabel  = 108
	idInstallBtn   = 109
	idCancelBtn    = 110

	wmInstallProgress = wininstall.WM_APP + 1
	wmInstallDone     = wininstall.WM_APP + 2
)

type installerUI struct {
	hwnd         uintptr
	hInst        uintptr
	payloadBytes []byte

	dirEdit      uintptr
	browseBtn    uintptr
	dataPreview  uintptr
	desktopChk   uintptr
	startMenuChk uintptr
	launchChk    uintptr
	progressBar  uintptr
	statusLabel  uintptr
	installBtn   uintptr
	cancelBtn    uintptr

	bodyFont  uintptr
	titleFont uintptr
	subFont   uintptr
	bannerH   int32

	mu          sync.Mutex
	statusText  string
	installErr  error
	installed   wininstall.Manifest
	done        bool
	installing  bool
}

var currentInst *installerUI

func main() {
	silent := flag.Bool("silent", false, "run silent installation without UI")
	dirFlag := flag.String("dir", "", "target installation directory")
	noShortcuts := flag.Bool("no-shortcuts", false, "skip desktop and start menu shortcuts")
	noLaunch := flag.Bool("no-launch", false, "do not launch H音乐厅 after installation")
	noRegistry := flag.Bool("no-registry", false, "skip HKCU Apps & Features registration")
	payloadZip := flag.String("payload-zip", "", "external payload zip path (dev builds only)")
	flag.Parse()

	payload, err := resolvePayloadBytes(*payloadZip)
	if err != nil {
		if *silent {
			log.Fatal(err)
		}
		wininstall.ShowMessageBox(0, "安装程序错误", err.Error(), wininstall.MB_OK|wininstall.MB_ICONERROR)
		return
	}

	targetDir := strings.TrimSpace(*dirFlag)
	if targetDir == "" {
		targetDir = wininstall.DefaultInstallDir()
	}

	if *silent {
		opts := wininstall.InstallOptions{
			InstallDir:              targetDir,
			CreateDesktopShortcut:   !*noShortcuts,
			CreateStartMenuShortcut: !*noShortcuts,
			RegisterUninstall:       !*noRegistry,
		}
		m, err := wininstall.Install(payload, opts, nil)
		if err != nil {
			log.Fatal(err)
		}
		if !*noLaunch {
			_ = exec.Command(filepath.Join(m.InstallDir, "H音乐厅.exe")).Start()
		}
		return
	}

	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	hInst, hIcon := wininstall.InitUI()
	const className = "HMusicHallInstallerClass"
	if err := wininstall.RegisterDialogClass(className, hInst, hIcon, syscall.NewCallback(instWndProc)); err != nil {
		wininstall.ShowMessageBox(0, "安装程序错误", err.Error(), wininstall.MB_OK|wininstall.MB_ICONERROR)
		return
	}

	s := wininstall.ScaleDPI
	ui := &installerUI{
		hInst:        hInst,
		payloadBytes: payload,
		bodyFont:     wininstall.CreateUIFont(9, wininstall.FW_NORMAL),
		titleFont:    wininstall.CreateUIFont(13, wininstall.FW_SEMIBOLD),
		subFont:      wininstall.CreateUIFont(9, wininstall.FW_NORMAL),
		bannerH:      s(76),
	}
	currentInst = ui

	hwnd := wininstall.CreateDialogWindow(className, "H音乐厅 · HMusicHall 安装向导", s(580), s(430), hInst)
	if hwnd == 0 {
		return
	}
	ui.hwnd = hwnd
	ui.buildControls(targetDir)
	wininstall.ShowWindow(hwnd, wininstall.SW_SHOW)
	wininstall.UpdateWindow(hwnd)
	wininstall.RunMessageLoop()
}

func (u *installerUI) buildControls(defaultDir string) {
	s := wininstall.ScaleDPI
	pad := s(24)
	fullW := s(516)
	y := u.bannerH + s(18)

	wininstall.CreateControl("STATIC", "请选择安装目录：",
		wininstall.WS_CHILD|wininstall.WS_VISIBLE|wininstall.SS_LEFT, 0,
		pad, y, fullW, s(20), u.hwnd, 0, u.hInst, u.bodyFont)
	y += s(24)

	u.dirEdit = wininstall.CreateControl("EDIT", defaultDir,
		wininstall.WS_CHILD|wininstall.WS_VISIBLE|wininstall.WS_TABSTOP|wininstall.ES_AUTOHSCROLL, wininstall.WS_EX_CLIENTEDGE,
		pad, y, s(422), s(28), u.hwnd, idDirEdit, u.hInst, u.bodyFont)

	u.browseBtn = wininstall.CreateControl("BUTTON", "浏览...",
		wininstall.WS_CHILD|wininstall.WS_VISIBLE|wininstall.WS_TABSTOP|wininstall.BS_PUSHBUTTON, 0,
		pad+s(430), y, s(86), s(28), u.hwnd, idBrowseBtn, u.hInst, u.bodyFont)
	y += s(34)

	u.dataPreview = wininstall.CreateControl("STATIC", "",
		wininstall.WS_CHILD|wininstall.WS_VISIBLE|wininstall.SS_LEFT|wininstall.SS_NOPREFIX, 0,
		pad, y, fullW, s(22), u.hwnd, idDataPreview, u.hInst, u.bodyFont)
	u.updateDataPreview(defaultDir)
	y += s(34)

	u.desktopChk = wininstall.CreateControl("BUTTON", "创建桌面快捷方式",
		wininstall.WS_CHILD|wininstall.WS_VISIBLE|wininstall.WS_TABSTOP|wininstall.BS_AUTOCHECKBOX, 0,
		pad, y, fullW, s(22), u.hwnd, idDesktopChk, u.hInst, u.bodyFont)
	wininstall.SetChecked(u.desktopChk, true)
	y += s(26)

	u.startMenuChk = wininstall.CreateControl("BUTTON", "创建开始菜单快捷方式与卸载入口",
		wininstall.WS_CHILD|wininstall.WS_VISIBLE|wininstall.WS_TABSTOP|wininstall.BS_AUTOCHECKBOX, 0,
		pad, y, fullW, s(22), u.hwnd, idStartMenuChk, u.hInst, u.bodyFont)
	wininstall.SetChecked(u.startMenuChk, true)
	y += s(26)

	u.launchChk = wininstall.CreateControl("BUTTON", "安装完成后立即启动 H音乐厅",
		wininstall.WS_CHILD|wininstall.WS_VISIBLE|wininstall.WS_TABSTOP|wininstall.BS_AUTOCHECKBOX, 0,
		pad, y, fullW, s(22), u.hwnd, idLaunchChk, u.hInst, u.bodyFont)
	wininstall.SetChecked(u.launchChk, true)
	y += s(34)

	u.progressBar = wininstall.CreateControl("msctls_progress32", "",
		wininstall.WS_CHILD|wininstall.WS_VISIBLE, 0,
		pad, y, fullW, s(18), u.hwnd, idProgressBar, u.hInst, 0)
	wininstall.SendMessage(u.progressBar, wininstall.PBM_SETRANGE32, 0, 100)
	y += s(24)

	u.statusLabel = wininstall.CreateControl("STATIC", "准备就绪。全部用户数据将独立保存于安装目录\\data 中。",
		wininstall.WS_CHILD|wininstall.WS_VISIBLE|wininstall.SS_LEFT|wininstall.SS_NOPREFIX, 0,
		pad, y, fullW, s(22), u.hwnd, idStatusLabel, u.hInst, u.bodyFont)

	btnY := s(345)
	u.installBtn = wininstall.CreateControl("BUTTON", "立即安装",
		wininstall.WS_CHILD|wininstall.WS_VISIBLE|wininstall.WS_TABSTOP|wininstall.BS_DEFPUSHBUTTON, 0,
		s(336), btnY, s(106), s(32), u.hwnd, idInstallBtn, u.hInst, u.bodyFont)
	u.cancelBtn = wininstall.CreateControl("BUTTON", "取消",
		wininstall.WS_CHILD|wininstall.WS_VISIBLE|wininstall.WS_TABSTOP|wininstall.BS_PUSHBUTTON, 0,
		s(450), btnY, s(90), s(32), u.hwnd, idCancelBtn, u.hInst, u.bodyFont)
}

func (u *installerUI) updateDataPreview(dir string) {
	trimmed := strings.TrimSpace(dir)
	if trimmed == "" {
		wininstall.SetWindowText(u.dataPreview, "数据目录：请先选择有效安装路径")
		return
	}
	wininstall.SetWindowText(u.dataPreview, "数据目录（歌单、缓存与账号）："+filepath.Join(filepath.Clean(trimmed), "data"))
}

func (u *installerUI) setControlsEnabled(enabled bool) {
	wininstall.EnableWindow(u.dirEdit, enabled)
	wininstall.EnableWindow(u.browseBtn, enabled)
	wininstall.EnableWindow(u.desktopChk, enabled)
	wininstall.EnableWindow(u.startMenuChk, enabled)
	wininstall.EnableWindow(u.launchChk, enabled)
	wininstall.EnableWindow(u.installBtn, enabled)
	wininstall.EnableWindow(u.cancelBtn, enabled)
}

func (u *installerUI) startInstall() {
	dir := strings.TrimSpace(wininstall.GetWindowText(u.dirEdit))
	if _, err := wininstall.ValidateInstallDir(dir); err != nil {
		wininstall.ShowMessageBox(u.hwnd, "路径无效", err.Error(), wininstall.MB_OK|wininstall.MB_ICONERROR)
		return
	}

	u.installing = true
	u.setControlsEnabled(false)

	opts := wininstall.InstallOptions{
		InstallDir:              dir,
		CreateDesktopShortcut:   wininstall.IsChecked(u.desktopChk),
		CreateStartMenuShortcut: wininstall.IsChecked(u.startMenuChk),
		RegisterUninstall:       true,
	}

	go func() {
		m, err := wininstall.Install(u.payloadBytes, opts, func(pct int, msg string) {
			u.mu.Lock()
			u.statusText = msg
			u.mu.Unlock()
			wininstall.PostMessage(u.hwnd, wmInstallProgress, uintptr(pct), 0)
		})
		u.mu.Lock()
		u.installed = m
		u.installErr = err
		u.mu.Unlock()
		wininstall.PostMessage(u.hwnd, wmInstallDone, 0, 0)
	}()
}

func instWndProc(hwnd uintptr, msg uint32, wp, lp uintptr) uintptr {
	u := currentInst
	switch msg {
	case wininstall.WM_PAINT:
		if u != nil {
			wininstall.DrawBanner(hwnd, "H音乐厅 · HMusicHall 安装向导", "所有应用数据、歌单与缓存均写入所选安装目录\\data，不占用系统用户目录", u.titleFont, u.subFont, u.bannerH)
			return 0
		}
	case wininstall.WM_COMMAND:
		id := int(wp & 0xFFFF)
		code := int((wp >> 16) & 0xFFFF)
		if u != nil {
			if id == idDirEdit && code == wininstall.EN_CHANGE {
				u.updateDataPreview(wininstall.GetWindowText(u.dirEdit))
				return 0
			}
			if code == wininstall.BN_CLICKED {
				switch id {
				case idBrowseBtn:
					if picked, ok := wininstall.BrowseFolderDialog(hwnd, "选择 H音乐厅 安装目录"); ok && picked != "" {
						nextDir := picked
						if !strings.EqualFold(filepath.Base(picked), "HMusicHall") {
							nextDir = filepath.Join(picked, "HMusicHall")
						}
						wininstall.SetWindowText(u.dirEdit, nextDir)
					}
					return 0
				case idCancelBtn:
					if !u.installing {
						wininstall.DestroyWindow(hwnd)
					}
					return 0
				case idInstallBtn:
					if u.done {
						if wininstall.IsChecked(u.launchChk) {
							exePath := filepath.Join(u.installed.InstallDir, "H音乐厅.exe")
							_ = exec.Command(exePath).Start()
						}
						wininstall.DestroyWindow(hwnd)
						return 0
					}
					u.startInstall()
					return 0
				}
			}
		}
	case wmInstallProgress:
		if u != nil {
			pct := int32(wp)
			wininstall.SendMessage(u.progressBar, wininstall.PBM_SETPOS, uintptr(pct), 0)
			u.mu.Lock()
			txt := u.statusText
			u.mu.Unlock()
			wininstall.SetWindowText(u.statusLabel, txt)
			return 0
		}
	case wmInstallDone:
		if u != nil {
			u.installing = false
			u.mu.Lock()
			err := u.installErr
			m := u.installed
			u.mu.Unlock()
			if err != nil {
				u.setControlsEnabled(true)
				wininstall.SendMessage(u.progressBar, wininstall.PBM_SETPOS, 0, 0)
				wininstall.SetWindowText(u.statusLabel, "安装失败："+err.Error())
				wininstall.ShowMessageBox(hwnd, "安装失败", err.Error(), wininstall.MB_OK|wininstall.MB_ICONERROR)
				return 0
			}
			u.done = true
			wininstall.SendMessage(u.progressBar, wininstall.PBM_SETPOS, 100, 0)
			wininstall.SetWindowText(u.statusLabel, "安装成功！数据目录已创建于："+m.DataDir)
			wininstall.SetWindowText(u.installBtn, "完成")
			wininstall.EnableWindow(u.installBtn, true)
			wininstall.EnableWindow(u.launchChk, true)
			wininstall.ShowWindow(u.cancelBtn, wininstall.SW_HIDE)
			return 0
		}
	case wininstall.WM_CLOSE:
		if u != nil && u.installing {
			return 0
		}
		wininstall.DestroyWindow(hwnd)
		return 0
	case wininstall.WM_DESTROY:
		wininstall.PostQuitMessage(0)
		return 0
	}
	_ = unsafe.Sizeof(0)
	return wininstall.DefWindowProc(hwnd, msg, wp, lp)
}
