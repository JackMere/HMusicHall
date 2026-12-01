//go:build windows

package main

import (
	"flag"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"syscall"

	"tinglan/native/internal/wininstall"
)

const (
	idRemoveDataCheck = 201
	idUninstallBtn    = 202
	idCancelBtn       = 203
)

type uninstallerUI struct {
	hwnd           uintptr
	hInst          uintptr
	installDir     string
	removeDataChk  uintptr
	uninstallBtn   uintptr
	cancelBtn      uintptr
	bodyFont       uintptr
	titleFont      uintptr
	subFont        uintptr
	bannerH        int32
}

var currentUninst *uninstallerUI

func main() {
	silent := flag.Bool("silent", false, "run without GUI")
	removeData := flag.Bool("remove-data", false, "also remove local data directory")
	dirFlag := flag.String("dir", "", "installation directory (default: directory of Uninstall.exe)")
	flag.Parse()

	installDir := *dirFlag
	if installDir == "" {
		exe, err := os.Executable()
		if err != nil {
			log.Fatal(err)
		}
		installDir = filepath.Dir(exe)
	}
	installDir = filepath.Clean(installDir)

	if *silent {
		if err := wininstall.Uninstall(installDir, *removeData, true); err != nil {
			log.Fatal(err)
		}
		return
	}

	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	hInst, hIcon := wininstall.InitUI()
	const className = "HMusicHallUninstallerClass"
	if err := wininstall.RegisterDialogClass(className, hInst, hIcon, syscall.NewCallback(uninstWndProc)); err != nil {
		wininstall.ShowMessageBox(0, "卸载程序错误", err.Error(), wininstall.MB_OK|wininstall.MB_ICONERROR)
		return
	}

	s := wininstall.ScaleDPI
	ui := &uninstallerUI{
		hInst:      hInst,
		installDir: installDir,
		bodyFont:   wininstall.CreateUIFont(9, wininstall.FW_NORMAL),
		titleFont:  wininstall.CreateUIFont(13, wininstall.FW_SEMIBOLD),
		subFont:    wininstall.CreateUIFont(9, wininstall.FW_NORMAL),
		bannerH:    s(76),
	}
	currentUninst = ui

	hwnd := wininstall.CreateDialogWindow(className, "卸载 H音乐厅 · HMusicHall", s(500), s(285), hInst)
	if hwnd == 0 {
		return
	}
	ui.hwnd = hwnd
	ui.buildControls()
	wininstall.ShowWindow(hwnd, wininstall.SW_SHOW)
	wininstall.UpdateWindow(hwnd)
	wininstall.RunMessageLoop()
}

func (u *uninstallerUI) buildControls() {
	s := wininstall.ScaleDPI
	pad := s(24)
	w := s(440)
	y := u.bannerH + s(18)

	wininstall.CreateControl("STATIC", "安装目录："+u.installDir,
		wininstall.WS_CHILD|wininstall.WS_VISIBLE|wininstall.SS_LEFT|wininstall.SS_NOPREFIX, 0,
		pad, y, w, s(22), u.hwnd, 0, u.hInst, u.bodyFont)
	y += s(26)

	wininstall.CreateControl("STATIC", "数据目录："+filepath.Join(u.installDir, "data"),
		wininstall.WS_CHILD|wininstall.WS_VISIBLE|wininstall.SS_LEFT|wininstall.SS_NOPREFIX, 0,
		pad, y, w, s(22), u.hwnd, 0, u.hInst, u.bodyFont)
	y += s(34)

	u.removeDataChk = wininstall.CreateControl("BUTTON", "同时删除本地数据目录（包含歌单、缓存与华为账号登录信息）",
		wininstall.WS_CHILD|wininstall.WS_VISIBLE|wininstall.WS_TABSTOP|wininstall.BS_AUTOCHECKBOX, 0,
		pad, y, w, s(24), u.hwnd, idRemoveDataCheck, u.hInst, u.bodyFont)

	btnY := s(205)
	u.uninstallBtn = wininstall.CreateControl("BUTTON", "开始卸载",
		wininstall.WS_CHILD|wininstall.WS_VISIBLE|wininstall.WS_TABSTOP|wininstall.BS_DEFPUSHBUTTON, 0,
		s(268), btnY, s(96), s(32), u.hwnd, idUninstallBtn, u.hInst, u.bodyFont)
	u.cancelBtn = wininstall.CreateControl("BUTTON", "取消",
		wininstall.WS_CHILD|wininstall.WS_VISIBLE|wininstall.WS_TABSTOP|wininstall.BS_PUSHBUTTON, 0,
		s(374), btnY, s(90), s(32), u.hwnd, idCancelBtn, u.hInst, u.bodyFont)
}

func uninstWndProc(hwnd uintptr, msg uint32, wp, lp uintptr) uintptr {
	u := currentUninst
	switch msg {
	case wininstall.WM_PAINT:
		if u != nil {
			wininstall.DrawBanner(hwnd, "卸载 H音乐厅 · HMusicHall", "移除应用程序与桌面快捷方式，可自主选择是否保留本地数据", u.titleFont, u.subFont, u.bannerH)
			return 0
		}
	case wininstall.WM_COMMAND:
		id := int(wp & 0xFFFF)
		code := int((wp >> 16) & 0xFFFF)
		if u != nil && code == wininstall.BN_CLICKED {
			switch id {
			case idCancelBtn:
				wininstall.DestroyWindow(hwnd)
				return 0
			case idUninstallBtn:
				removeData := wininstall.IsChecked(u.removeDataChk)
				wininstall.EnableWindow(u.uninstallBtn, false)
				wininstall.EnableWindow(u.cancelBtn, false)
				if err := wininstall.Uninstall(u.installDir, removeData, true); err != nil {
					wininstall.ShowMessageBox(hwnd, "卸载失败", err.Error(), wininstall.MB_OK|wininstall.MB_ICONERROR)
					wininstall.EnableWindow(u.uninstallBtn, true)
					wininstall.EnableWindow(u.cancelBtn, true)
					return 0
				}
				note := "H音乐厅已成功卸载。"
				if !removeData {
					note += "\n\n您的本地数据已保留于：\n" + filepath.Join(u.installDir, "data")
				}
				wininstall.ShowMessageBox(hwnd, "卸载完成", note, wininstall.MB_OK|wininstall.MB_ICONINFORMATION)
				wininstall.DestroyWindow(hwnd)
				return 0
			}
		}
	case wininstall.WM_CLOSE:
		wininstall.DestroyWindow(hwnd)
		return 0
	case wininstall.WM_DESTROY:
		wininstall.PostQuitMessage(0)
		return 0
	}
	return wininstall.DefWindowProc(hwnd, msg, wp, lp)
}
