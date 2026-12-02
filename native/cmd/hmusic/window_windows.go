//go:build windows

package main

import (
	"errors"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"github.com/wailsapp/go-webview2/webviewloader"
	"github.com/zzl/go-com/com"
	"github.com/zzl/go-webview2/wv2"
	"github.com/zzl/go-win32api/v2/win32"
)

const (
	wmHMusicDrag      = win32.WM_APP + 10
	wmHMusicMinimize  = win32.WM_APP + 11
	wmHMusicMaximize  = win32.WM_APP + 12
	wmHMusicClose     = win32.WM_APP + 13
	wmHMusicQuit      = win32.WM_APP + 14
	wmHMusicMiniEnter = win32.WM_APP + 15
	wmHMusicMiniExit  = win32.WM_APP + 16
	wmHMusicShow      = win32.WM_APP + 17
	wmHMusicPetShow   = win32.WM_APP + 18
	wmHMusicPetHide   = win32.WM_APP + 19
	wmHMusicPetDrag   = win32.WM_APP + 20
	wmHMusicTray      = win32.WM_APP + 30

	trayCmdShow     = 1001
	trayCmdMini     = 1002
	trayCmdPlay     = 1003
	trayCmdPrev     = 1004
	trayCmdNext     = 1005
	trayCmdQuit     = 1006
	trayCmdPet      = 1007
	trayIconID      = 1

	wmWinMove          = 0x0003
	wmWinMoving        = 0x0216
	wmWinEnterSizeMove = 0x0231
	wmWinExitSizeMove  = 0x0232
	petGazeRadiusPx    = 440.0
)

type cursorPoint struct {
	X, Y int32
}

var (
	user32PetAPI     = syscall.NewLazyDLL("user32.dll")
	procGetCursorPos = user32PetAPI.NewProc("GetCursorPos")
)

type dwmMargins struct {
	Left, Right, Top, Bottom int32
}

var (
	dwmAPI                 = syscall.NewLazyDLL("dwmapi.dll")
	procDwmSetWindowAttr   = dwmAPI.NewProc("DwmSetWindowAttribute")
	procDwmExtendFrame     = dwmAPI.NewProc("DwmExtendFrameIntoClientArea")
	mainWinClassOnce       sync.Once
	mainWinClassOK         bool
	mainWinCallback        = syscall.NewCallback(mainWndProc)
	mainWindows            sync.Map
	petWinClassOnce        sync.Once
	petWinClassOK          bool
	petWinCallback         = syscall.NewCallback(petWndProc)
	petWindows             sync.Map
)

type mainHostWindow struct {
	hwnd           win32.HWND
	env            *wv2.ICoreWebView2Environment
	controller     *wv2.ICoreWebView2Controller
	view           *wv2.ICoreWebView2
	petHwnd        win32.HWND
	petController  *wv2.ICoreWebView2Controller
	petView        *wv2.ICoreWebView2
	engine         *Engine
	baseURL        string
	minW, minH     int32
	miniW, miniH   int32
	petW, petH     int32
	miniMode       bool
	petVisible     bool
	pendingPetShow bool
	savedRect      win32.RECT
	savedZoomed    bool
	forceQuit      bool
	trayAdded      bool
	petDragging    bool
	petDragLastX   int32
	petDragLastY   int32
	petDragLastAt  time.Time
	petWatchOnce   sync.Once
	petWatchStop   chan struct{}
	petStopOnce    sync.Once
}

func (w *mainHostWindow) resize() {
	if w.controller != nil {
		var rect win32.RECT
		win32.GetClientRect(w.hwnd, &rect)
		w.controller.SetBounds(wv2.TagRECT(rect))
	}
}

func lparamPtr(lp win32.LPARAM) unsafe.Pointer {
	p := uintptr(lp)
	return *(*unsafe.Pointer)(unsafe.Pointer(&p))
}

func mainWndProc(hwnd win32.HWND, msg uint32, wp win32.WPARAM, lp win32.LPARAM) win32.LRESULT {
	// Handle WM_NCCALCSIZE unconditionally (even during CreateWindowEx before
	// mainWindows.Store) so Windows never paints a native caption or outer frame.
	if msg == win32.WM_NCCALCSIZE {
		if wp != 0 {
			if win32.IsZoomed(hwnd) != 0 {
				params := (*win32.NCCALCSIZE_PARAMS)(lparamPtr(lp))
				cxFrame, _ := win32.GetSystemMetrics(win32.SM_CXSIZEFRAME)
				cyFrame, _ := win32.GetSystemMetrics(win32.SM_CYSIZEFRAME)
				padded, _ := win32.GetSystemMetrics(win32.SM_CXPADDEDBORDER)
				fx := cxFrame + padded
				fy := cyFrame + padded
				params.Rgrc[0].Left += fx
				params.Rgrc[0].Top += fy
				params.Rgrc[0].Right -= fx
				params.Rgrc[0].Bottom -= fy
			}
			return 0
		}
		return 0
	}

	if val, ok := mainWindows.Load(hwnd); ok {
		w := val.(*mainHostWindow)
		switch msg {
		case win32.WM_NCHITTEST:
			if !w.miniMode && win32.IsZoomed(hwnd) == 0 {
				if hit := borderHitTest(hwnd, lp); hit != 0 {
					return win32.LRESULT(hit)
				}
			}
		case win32.WM_GETMINMAXINFO:
			mmi := (*win32.MINMAXINFO)(lparamPtr(lp))
			if w.miniMode {
				mmi.PtMinTrackSize.X = w.miniW
				mmi.PtMinTrackSize.Y = w.miniH
			} else {
				mmi.PtMinTrackSize.X = w.minW
				mmi.PtMinTrackSize.Y = w.minH
			}
			return 0
		case win32.WM_SIZE:
			w.resize()
			return 0
		case win32.WM_CLOSE:
			if !w.forceQuit && w.engine != nil && w.engine.CloseToTray() {
				win32.ShowWindow(hwnd, win32.SW_HIDE)
				return 0
			}
			w.removeTrayIcon()
			win32.DestroyWindow(hwnd)
			return 0
		case win32.WM_DESTROY:
			w.removeTrayIcon()
			win32.PostQuitMessage(0)
			return 0
		case wmHMusicDrag:
			win32.ReleaseCapture()
			win32.SendMessage(hwnd, win32.WM_NCLBUTTONDOWN, win32.WPARAM(win32.HTCAPTION), 0)
			return 0
		case wmHMusicMinimize:
			win32.ShowWindow(hwnd, win32.SW_MINIMIZE)
			return 0
		case wmHMusicMaximize:
			if w.miniMode {
				w.exitMiniMode()
				if w.engine != nil {
					w.engine.SetMiniMode(false)
				}
				return 0
			}
			if win32.IsZoomed(hwnd) != 0 {
				win32.ShowWindow(hwnd, win32.SW_RESTORE)
			} else {
				win32.ShowWindow(hwnd, win32.SW_MAXIMIZE)
			}
			return 0
		case wmHMusicClose:
			win32.PostMessage(hwnd, win32.WM_CLOSE, 0, 0)
			return 0
		case wmHMusicQuit:
			w.forceQuit = true
			w.destroyPetWindow()
			win32.PostMessage(hwnd, win32.WM_CLOSE, 0, 0)
			return 0
		case wmHMusicShow:
			w.restoreWindow()
			return 0
		case wmHMusicMiniEnter:
			w.enterMiniMode()
			return 0
		case wmHMusicMiniExit:
			w.exitMiniMode()
			return 0
		case wmHMusicPetShow:
			w.showPetWindow()
			return 0
		case wmHMusicPetHide:
			w.hidePetWindow()
			return 0
		case wmHMusicPetDrag:
			if w.petHwnd != 0 {
				win32.ReleaseCapture()
				win32.SendMessage(w.petHwnd, win32.WM_NCLBUTTONDOWN, win32.WPARAM(win32.HTCAPTION), 0)
			}
			return 0
		case wmHMusicTray:
			switch uint32(lp) {
			case win32.WM_LBUTTONUP, win32.WM_LBUTTONDBLCLK:
				w.restoreWindow()
			case win32.WM_RBUTTONUP, win32.WM_CONTEXTMENU:
				w.showTrayMenu()
			}
			return 0
		case win32.WM_COMMAND:
			switch uint32(wp) & 0xffff {
			case trayCmdShow:
				w.restoreWindow()
			case trayCmdMini:
				if w.engine != nil {
					next := !w.engine.MiniMode()
					w.engine.SetMiniMode(next)
					if next {
						w.enterMiniMode()
					} else {
						w.exitMiniMode()
					}
				}
			case trayCmdPet:
				if w.engine != nil {
					next := !w.engine.PetOpen()
					w.engine.SetPetOpen(next)
					if next {
						w.showPetWindow()
					} else {
						w.hidePetWindow()
					}
				}
			case trayCmdPlay:
				if w.engine != nil {
					w.engine.TogglePlay()
				}
			case trayCmdPrev:
				if w.engine != nil {
					w.engine.StepPlayback(-1)
				}
			case trayCmdNext:
				if w.engine != nil {
					w.engine.StepPlayback(1)
				}
			case trayCmdQuit:
				w.forceQuit = true
				w.destroyPetWindow()
				win32.PostMessage(hwnd, win32.WM_CLOSE, 0, 0)
			}
			return 0
		}
	}
	return win32.DefWindowProc(hwnd, msg, wp, lp)
}

func borderHitTest(hwnd win32.HWND, lp win32.LPARAM) uint32 {
	var rc win32.RECT
	win32.GetWindowRect(hwnd, &rc)
	x := int32(int16(uint32(lp) & 0xffff))
	y := int32(int16((uint32(lp) >> 16) & 0xffff))
	const border = 6
	left := x >= rc.Left && x < rc.Left+border
	right := x <= rc.Right && x > rc.Right-border
	top := y >= rc.Top && y < rc.Top+border
	bottom := y <= rc.Bottom && y > rc.Bottom-border
	switch {
	case top && left:
		return 13 // HTTOPLEFT
	case top && right:
		return 14 // HTTOPRIGHT
	case bottom && left:
		return 16 // HTBOTTOMLEFT
	case bottom && right:
		return 17 // HTBOTTOMRIGHT
	case left:
		return 10 // HTLEFT
	case right:
		return 11 // HTRIGHT
	case top:
		return 12 // HTTOP
	case bottom:
		return 15 // HTBOTTOM
	}
	return 0
}

func (w *mainHostWindow) restoreWindow() {
	win32.ShowWindow(w.hwnd, win32.SW_SHOW)
	if win32.IsIconic(w.hwnd) != 0 {
		win32.ShowWindow(w.hwnd, win32.SW_RESTORE)
	}
	win32.SetForegroundWindow(w.hwnd)
	w.resize()
}

func (w *mainHostWindow) enterMiniMode() {
	if w.miniMode {
		w.restoreWindow()
		return
	}
	w.savedZoomed = win32.IsZoomed(w.hwnd) != 0
	if w.savedZoomed {
		win32.ShowWindow(w.hwnd, win32.SW_RESTORE)
	}
	win32.GetWindowRect(w.hwnd, &w.savedRect)
	w.miniMode = true

	var mi win32.MONITORINFO
	mi.CbSize = uint32(unsafe.Sizeof(mi))
	mon := win32.MonitorFromWindow(w.hwnd, win32.MONITOR_DEFAULTTONEAREST)
	x, y := int32(80), int32(80)
	if win32.GetMonitorInfo(mon, &mi) != 0 {
		margin := int32(24)
		x = mi.RcWork.Right - w.miniW - margin
		y = mi.RcWork.Bottom - w.miniH - margin
	}
	win32.SetWindowPos(w.hwnd, win32.HWND_TOPMOST, x, y, w.miniW, w.miniH, win32.SWP_SHOWWINDOW|win32.SWP_FRAMECHANGED)
	w.resize()
}

func (w *mainHostWindow) exitMiniMode() {
	if !w.miniMode {
		w.restoreWindow()
		return
	}
	w.miniMode = false
	notTopmost := ^win32.HWND(1) // HWND_NOTOPMOST (-2)
	width := w.savedRect.Right - w.savedRect.Left
	height := w.savedRect.Bottom - w.savedRect.Top
	if width < w.minW || height < w.minH {
		width = w.minW + 200
		height = w.minH + 140
	}
	win32.SetWindowPos(w.hwnd, notTopmost, w.savedRect.Left, w.savedRect.Top, width, height, win32.SWP_SHOWWINDOW|win32.SWP_FRAMECHANGED)
	if w.savedZoomed {
		win32.ShowWindow(w.hwnd, win32.SW_MAXIMIZE)
	}
	win32.SetForegroundWindow(w.hwnd)
	w.resize()
}

func (w *mainHostWindow) addTrayIcon(icon win32.HICON) {
	if w.trayAdded {
		return
	}
	var nid win32.NOTIFYICONDATAW
	nid.CbSize = uint32(unsafe.Sizeof(nid))
	nid.HWnd = w.hwnd
	nid.UID = trayIconID
	nid.UFlags = win32.NIF_MESSAGE | win32.NIF_ICON | win32.NIF_TIP
	nid.UCallbackMessage = wmHMusicTray
	nid.HIcon = icon
	tip, _ := syscall.UTF16FromString("H音乐厅 · 华为音乐直连")
	copy(nid.SzTip[:], tip)
	if win32.Shell_NotifyIcon(win32.NIM_ADD, &nid) != 0 {
		w.trayAdded = true
	}
}

func (w *mainHostWindow) removeTrayIcon() {
	if !w.trayAdded {
		return
	}
	var nid win32.NOTIFYICONDATAW
	nid.CbSize = uint32(unsafe.Sizeof(nid))
	nid.HWnd = w.hwnd
	nid.UID = trayIconID
	_ = win32.Shell_NotifyIcon(win32.NIM_DELETE, &nid)
	w.trayAdded = false
}

func (w *mainHostWindow) showTrayMenu() {
	menu, _ := win32.CreatePopupMenu()
	if menu == 0 {
		return
	}
	defer win32.DestroyMenu(menu)

	appendItem := func(id uint32, label string) {
		_, _ = win32.AppendMenu(menu, win32.MF_STRING, uintptr(id), win32.StrToPwstr(label))
	}
	appendItem(trayCmdShow, "显示主窗口")
	if w.miniMode {
		appendItem(trayCmdMini, "恢复完整窗口")
	} else {
		appendItem(trayCmdMini, "切换小窗模式")
	}
	if w.petVisible {
		appendItem(trayCmdPet, "隐藏 DJ 小猫桌宠")
	} else {
		appendItem(trayCmdPet, "显示 DJ 小猫桌宠")
	}
	_, _ = win32.AppendMenu(menu, win32.MF_SEPARATOR, 0, nil)
	appendItem(trayCmdPlay, "播放 / 暂停")
	appendItem(trayCmdPrev, "上一首")
	appendItem(trayCmdNext, "下一首")
	_, _ = win32.AppendMenu(menu, win32.MF_SEPARATOR, 0, nil)
	appendItem(trayCmdQuit, "退出 H音乐厅")

	var pt win32.POINT
	_, _ = win32.GetCursorPos(&pt)
	win32.SetForegroundWindow(w.hwnd)
	_, _ = win32.TrackPopupMenu(menu, win32.TPM_LEFTALIGN|win32.TPM_BOTTOMALIGN|win32.TPM_RIGHTBUTTON, pt.X, pt.Y, 0, w.hwnd, nil)
	win32.PostMessage(w.hwnd, win32.WM_NULL, 0, 0)
}

func applyDarkDwm(hwnd win32.HWND) {
	dark := int32(1)
	_, _, _ = procDwmSetWindowAttr.Call(uintptr(hwnd), 20, uintptr(unsafe.Pointer(&dark)), unsafe.Sizeof(dark))
	rounded := int32(2) // DWMWCP_ROUND
	_, _, _ = procDwmSetWindowAttr.Call(uintptr(hwnd), 33, uintptr(unsafe.Pointer(&rounded)), unsafe.Sizeof(rounded))
	noBorder := uint32(0xFFFFFFFE) // DWMWA_COLOR_NONE suppresses the 1px grey border
	_, _, _ = procDwmSetWindowAttr.Call(uintptr(hwnd), 34, uintptr(unsafe.Pointer(&noBorder)), unsafe.Sizeof(noBorder))
	margins := dwmMargins{Bottom: 1}
	_, _, _ = procDwmExtendFrame.Call(uintptr(hwnd), uintptr(unsafe.Pointer(&margins)))
}

func applyTransparentPetDwm(hwnd win32.HWND) {
	dark := int32(1)
	_, _, _ = procDwmSetWindowAttr.Call(uintptr(hwnd), 20, uintptr(unsafe.Pointer(&dark)), unsafe.Sizeof(dark))
	noRound := int32(1) // DWMWCP_DONOTROUND avoids OS rectangular window shadow around transparent pet
	_, _, _ = procDwmSetWindowAttr.Call(uintptr(hwnd), 33, uintptr(unsafe.Pointer(&noRound)), unsafe.Sizeof(noRound))
	noBorder := uint32(0xFFFFFFFE)
	_, _, _ = procDwmSetWindowAttr.Call(uintptr(hwnd), 34, uintptr(unsafe.Pointer(&noBorder)), unsafe.Sizeof(noBorder))
	margins := dwmMargins{-1, -1, -1, -1}
	_, _, _ = procDwmExtendFrame.Call(uintptr(hwnd), uintptr(unsafe.Pointer(&margins)))
}

type uiEnvHandler struct {
	complete func(webviewloader.HRESULT, *webviewloader.ICoreWebView2Environment)
}

func (e *uiEnvHandler) EnvironmentCompleted(hr webviewloader.HRESULT, env *webviewloader.ICoreWebView2Environment) webviewloader.HRESULT {
	e.complete(hr, env)
	return 0
}

func runWindow(baseURL, profileDir string, engine *Engine, srv *Server) error {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	if _, err := webviewloader.GetAvailableCoreWebView2BrowserVersionString(""); err != nil {
		return errors.New("需要安装 Microsoft Edge WebView2 Runtime 才能运行图形界面")
	}

	if hr := win32.CoInitializeEx(nil, win32.COINIT_APARTMENTTHREADED); hr < 0 {
		return errors.New("COM initialization failed")
	}
	defer win32.CoUninitialize()
	com.InitializeContext()
	defer com.UninitializeContext()
	scope := com.NewScope()
	defer scope.Leave()

	instance, _ := win32.GetModuleHandle(nil)
	appIcon, _ := win32.LoadIcon(instance, win32.MAKEINTRESOURCE(1))
	className := win32.StrToPwstr("HMusicHallWindow")
	mainWinClassOnce.Do(func() {
		class := win32.WNDCLASSEX{
			LpfnWndProc:   mainWinCallback,
			HInstance:     instance,
			LpszClassName: className,
		}
		class.CbSize = uint32(unsafe.Sizeof(class))
		class.HCursor, _ = win32.LoadCursor(0, win32.IDC_ARROW)
		class.HIcon = appIcon
		class.HIconSm = appIcon
		class.HbrBackground = win32.CreateSolidBrush(0x00110A08) // #080A11 BGR
		atom, _ := win32.RegisterClassEx(&class)
		mainWinClassOK = atom != 0
	})
	if !mainWinClassOK {
		return errors.New("window class registration failed")
	}

	// WS_POPUP + WS_THICKFRAME (without WS_CAPTION) removes the Windows outer
	// title frame completely while keeping snap, minimize/maximize and resize.
	style := win32.WS_POPUP | win32.WS_THICKFRAME | win32.WS_MINIMIZEBOX | win32.WS_MAXIMIZEBOX | win32.WS_SYSMENU
	hwnd, _ := win32.CreateWindowEx(0, className, win32.StrToPwstr("H音乐厅"),
		style, win32.CW_USEDEFAULT, win32.CW_USEDEFAULT, 1320, 840, 0, 0, instance, nil)
	if hwnd == 0 {
		return errors.New("window creation failed")
	}

	dpi := win32.GetDpiForWindow(hwnd)
	if dpi == 0 {
		dpi = 96
	}
	wPx := int32(1320 * dpi / 96)
	hPx := int32(840 * dpi / 96)
	minW := int32(980 * dpi / 96)
	minH := int32(640 * dpi / 96)
	miniW := int32(384 * dpi / 96)
	miniH := int32(138 * dpi / 96)
	petW := int32(360 * dpi / 96)
	petH := int32(320 * dpi / 96)

	var mi win32.MONITORINFO
	mi.CbSize = uint32(unsafe.Sizeof(mi))
	mon := win32.MonitorFromWindow(hwnd, win32.MONITOR_DEFAULTTONEAREST)
	xPos, yPos := int32(120), int32(80)
	if win32.GetMonitorInfo(mon, &mi) != 0 {
		workW := mi.RcWork.Right - mi.RcWork.Left
		workH := mi.RcWork.Bottom - mi.RcWork.Top
		if wPx > workW {
			wPx = workW
		}
		if hPx > workH {
			hPx = workH
		}
		xPos = mi.RcWork.Left + (workW-wPx)/2
		yPos = mi.RcWork.Top + (workH-hPx)/2
	}

	w := &mainHostWindow{
		hwnd:    hwnd,
		engine:  engine,
		baseURL: baseURL,
		minW:    minW,
		minH:    minH,
		miniW:   miniW,
		miniH:   miniH,
		petW:    petW,
		petH:    petH,
	}
	mainWindows.Store(hwnd, w)
	defer mainWindows.Delete(hwnd)
	defer w.removeTrayIcon()
	defer func() {
		w.destroyPetWindow()
		if w.controller != nil {
			w.controller.Close()
			w.controller.Release()
		}
		if w.view != nil {
			w.view.Release()
		}
		if w.env != nil {
			w.env.Release()
		}
	}()

	win32.SetWindowPos(hwnd, 0, xPos, yPos, wPx, hPx, win32.SWP_NOZORDER|win32.SWP_FRAMECHANGED)
	applyDarkDwm(hwnd)
	w.addTrayIcon(appIcon)

	srv.SetWindowAction(func(action string) {
		switch action {
		case "drag":
			win32.PostMessage(hwnd, wmHMusicDrag, 0, 0)
		case "minimize":
			win32.PostMessage(hwnd, wmHMusicMinimize, 0, 0)
		case "maximize":
			win32.PostMessage(hwnd, wmHMusicMaximize, 0, 0)
		case "close":
			win32.PostMessage(hwnd, wmHMusicClose, 0, 0)
		case "quit":
			win32.PostMessage(hwnd, wmHMusicQuit, 0, 0)
		case "show":
			win32.PostMessage(hwnd, wmHMusicShow, 0, 0)
		case "mini-enter":
			win32.PostMessage(hwnd, wmHMusicMiniEnter, 0, 0)
		case "mini-exit":
			win32.PostMessage(hwnd, wmHMusicMiniExit, 0, 0)
		case "pet-show":
			win32.PostMessage(hwnd, wmHMusicPetShow, 0, 0)
		case "pet-hide":
			win32.PostMessage(hwnd, wmHMusicPetHide, 0, 0)
		case "pet-drag":
			win32.PostMessage(hwnd, wmHMusicPetDrag, 0, 0)
		}
	})

	dataDir := filepath.Join(profileDir, "webview2-ui")
	_ = os.MkdirAll(dataDir, 0o700)

	envHandler := &uiEnvHandler{complete: func(hr webviewloader.HRESULT, env *webviewloader.ICoreWebView2Environment) {
		if hr < 0 || env == nil {
			win32.PostMessage(hwnd, wmHMusicQuit, 0, 0)
			return
		}
		e := (*wv2.ICoreWebView2Environment)(unsafe.Pointer(env))
		e.AddRef()
		w.env = e
		ctrlHandler := wv2.NewICoreWebView2CreateCoreWebView2ControllerCompletedHandlerByFunc(func(hr com.Error, controller *wv2.ICoreWebView2Controller) com.Error {
			if hr.FAILED() || controller == nil {
				win32.PostMessage(hwnd, wmHMusicQuit, 0, 0)
				return 0
			}
			controller.AddRef()
			w.controller = controller
			var ctrl2 *wv2.ICoreWebView2Controller2
			if controller.QueryInterface(&wv2.IID_ICoreWebView2Controller2, unsafe.Pointer(&ctrl2)) >= 0 && ctrl2 != nil {
				_ = ctrl2.SetDefaultBackgroundColor(wv2.COREWEBVIEW2_COLOR{A: 255, R: 8, G: 10, B: 17})
				ctrl2.Release()
			}
			if controller.GetCoreWebView2(&w.view).FAILED() || w.view == nil {
				win32.PostMessage(hwnd, wmHMusicQuit, 0, 0)
				return 0
			}
			configureWebViewInstance(w.view, w.baseURL)
			w.resize()
			w.view.Navigate(baseURL)
			if w.pendingPetShow {
				w.pendingPetShow = false
				w.showPetWindow()
			}
			return 0
		}, true)
		_ = e.CreateCoreWebView2Controller(hwnd, ctrlHandler)
	}}

	if err := webviewloader.CreateCoreWebView2EnvironmentWithOptions(envHandler, webviewloader.WithUserDataFolder(dataDir)); err != nil {
		return err
	}

	win32.ShowWindow(hwnd, win32.SW_SHOW)
	win32.UpdateWindow(hwnd)

	var msg win32.MSG
	for {
		ret, _ := win32.GetMessage(&msg, 0, 0, 0)
		if ret <= 0 {
			break
		}
		win32.TranslateMessage(&msg)
		win32.DispatchMessage(&msg)
	}
	runtime.KeepAlive(envHandler)
	return nil
}

func configureWebViewInstance(view *wv2.ICoreWebView2, baseURL string) {
	if view == nil {
		return
	}
	var settings *wv2.ICoreWebView2Settings
	if view.GetSettings(&settings).FAILED() || settings == nil {
		return
	}
	defer settings.Release()
	_ = settings.SetAreDefaultContextMenusEnabled(0)
	_ = settings.SetAreDevToolsEnabled(0)
	_ = settings.SetIsStatusBarEnabled(0)

	var token wv2.EventRegistrationToken
	_ = view.Add_NavigationStarting(wv2.NewICoreWebView2NavigationStartingEventHandlerByFunc(func(_ *wv2.ICoreWebView2, args *wv2.ICoreWebView2NavigationStartingEventArgs) com.Error {
		var uri win32.PWSTR
		if args.GetUri(&uri).FAILED() {
			args.SetCancel(1)
			return 0
		}
		defer win32.CoTaskMemFree(unsafe.Pointer(uri))
		raw := win32.PwstrToStr(uri)
		if !strings.HasPrefix(raw, baseURL) {
			args.SetCancel(1)
		}
		return 0
	}, true), &token)

	_ = view.Add_NewWindowRequested(wv2.NewICoreWebView2NewWindowRequestedEventHandlerByFunc(func(_ *wv2.ICoreWebView2, args *wv2.ICoreWebView2NewWindowRequestedEventArgs) com.Error {
		args.SetHandled(1)
		return 0
	}, true), &token)
}

func petWndProc(hwnd win32.HWND, msg uint32, wp win32.WPARAM, lp win32.LPARAM) win32.LRESULT {
	if msg == win32.WM_NCCALCSIZE {
		return 0
	}
	if msg == win32.WM_ERASEBKGND {
		return 1
	}
	if val, ok := petWindows.Load(hwnd); ok {
		w := val.(*mainHostWindow)
		switch msg {
		case win32.WM_SIZE:
			w.resizePet()
			return 0
		case wmWinEnterSizeMove:
			var rc win32.RECT
			win32.GetWindowRect(hwnd, &rc)
			w.petDragging = true
			w.petDragLastX = rc.Left
			w.petDragLastY = rc.Top
			w.petDragLastAt = time.Now()
			if w.engine != nil {
				w.engine.BroadcastPetEvent("pet_drag", map[string]any{"dragging": true, "vx": 0, "vy": 0})
			}
		case wmWinMoving, wmWinMove:
			if w.petDragging && w.engine != nil {
				now := time.Now()
				if now.Sub(w.petDragLastAt) >= 28*time.Millisecond {
					var rc win32.RECT
					win32.GetWindowRect(hwnd, &rc)
					dx := rc.Left - w.petDragLastX
					dy := rc.Top - w.petDragLastY
					w.petDragLastX = rc.Left
					w.petDragLastY = rc.Top
					w.petDragLastAt = now
					w.engine.BroadcastPetEvent("pet_drag", map[string]any{"dragging": true, "vx": dx, "vy": dy})
				}
			}
		case wmWinExitSizeMove:
			if w.petDragging {
				w.petDragging = false
				if w.engine != nil {
					w.engine.BroadcastPetEvent("pet_drag", map[string]any{"dragging": false, "vx": 0, "vy": 0})
				}
			}
		case win32.WM_CLOSE:
			if !w.forceQuit {
				w.hidePetWindow()
				if w.engine != nil {
					w.engine.SetPetOpen(false)
				}
				return 0
			}
			win32.DestroyWindow(hwnd)
			return 0
		case win32.WM_DESTROY:
			petWindows.Delete(hwnd)
			return 0
		}
	}
	return win32.DefWindowProc(hwnd, msg, wp, lp)
}

func (w *mainHostWindow) resizePet() {
	if w.petController != nil && w.petHwnd != 0 {
		var rect win32.RECT
		win32.GetClientRect(w.petHwnd, &rect)
		w.petController.SetBounds(wv2.TagRECT(rect))
	}
}

func (w *mainHostWindow) showPetWindow() {
	if w.env == nil {
		w.pendingPetShow = true
		return
	}
	if w.petHwnd != 0 {
		w.petVisible = true
		win32.SetWindowPos(w.petHwnd, win32.HWND_TOPMOST, 0, 0, 0, 0, win32.SWP_NOMOVE|win32.SWP_NOSIZE|win32.SWP_SHOWWINDOW)
		w.resizePet()
		return
	}

	instance, _ := win32.GetModuleHandle(nil)
	appIcon, _ := win32.LoadIcon(instance, win32.MAKEINTRESOURCE(1))
	className := win32.StrToPwstr("HMusicHallPetWindow")
	petWinClassOnce.Do(func() {
		class := win32.WNDCLASSEX{
			LpfnWndProc:   petWinCallback,
			HInstance:     instance,
			LpszClassName: className,
		}
		class.CbSize = uint32(unsafe.Sizeof(class))
		class.HCursor, _ = win32.LoadCursor(0, win32.IDC_ARROW)
		class.HIcon = appIcon
		class.HIconSm = appIcon
		class.HbrBackground = win32.CreateSolidBrush(0)
		atom, _ := win32.RegisterClassEx(&class)
		petWinClassOK = atom != 0
	})
	if !petWinClassOK {
		return
	}

	var mi win32.MONITORINFO
	mi.CbSize = uint32(unsafe.Sizeof(mi))
	mon := win32.MonitorFromWindow(w.hwnd, win32.MONITOR_DEFAULTTONEAREST)
	xPos, yPos := int32(120), int32(120)
	if win32.GetMonitorInfo(mon, &mi) != 0 {
		xPos = mi.RcWork.Right - w.petW - 28
		yPos = mi.RcWork.Bottom - w.petH - 28
	}

	exStyle := win32.WINDOW_EX_STYLE(win32.WS_EX_TOPMOST | win32.WS_EX_TOOLWINDOW)
	petHwnd, _ := win32.CreateWindowEx(exStyle, className, win32.StrToPwstr("H音乐厅 · 嘉禾"),
		win32.WS_POPUP, xPos, yPos, w.petW, w.petH, 0, 0, instance, nil)
	if petHwnd == 0 {
		return
	}

	w.petHwnd = petHwnd
	w.petVisible = true
	petWindows.Store(petHwnd, w)
	applyTransparentPetDwm(petHwnd)
	win32.SetWindowPos(petHwnd, win32.HWND_TOPMOST, xPos, yPos, w.petW, w.petH, win32.SWP_SHOWWINDOW|win32.SWP_FRAMECHANGED)
	w.startPetCursorWatcher()

	petURL := w.baseURL + "/?mode=pet"
	ctrlHandler := wv2.NewICoreWebView2CreateCoreWebView2ControllerCompletedHandlerByFunc(func(hr com.Error, controller *wv2.ICoreWebView2Controller) com.Error {
		if hr.FAILED() || controller == nil {
			return 0
		}
		controller.AddRef()
		w.petController = controller
		var ctrl2 *wv2.ICoreWebView2Controller2
		if controller.QueryInterface(&wv2.IID_ICoreWebView2Controller2, unsafe.Pointer(&ctrl2)) >= 0 && ctrl2 != nil {
			_ = ctrl2.SetDefaultBackgroundColor(wv2.COREWEBVIEW2_COLOR{A: 0, R: 0, G: 0, B: 0})
			ctrl2.Release()
		}
		if controller.GetCoreWebView2(&w.petView).FAILED() || w.petView == nil {
			return 0
		}
		configureWebViewInstance(w.petView, w.baseURL)
		w.resizePet()
		w.petView.Navigate(petURL)
		return 0
	}, true)
	_ = w.env.CreateCoreWebView2Controller(petHwnd, ctrlHandler)
}

func (w *mainHostWindow) startPetCursorWatcher() {
	w.petWatchOnce.Do(func() {
		w.petWatchStop = make(chan struct{})
		stopCh := w.petWatchStop
		go func() {
			ticker := time.NewTicker(50 * time.Millisecond)
			defer ticker.Stop()
			wasInRange := false
			lastX, lastY := int32(0), int32(0)
			for {
				select {
				case <-stopCh:
					return
				case <-ticker.C:
					if !w.petVisible || w.petHwnd == 0 || w.petDragging || w.engine == nil {
						if wasInRange && w.engine != nil {
							wasInRange = false
							w.engine.BroadcastPetEvent("pet_cursor", map[string]any{"inRange": false})
						}
						continue
					}
					var pt cursorPoint
					ok, _, _ := procGetCursorPos.Call(uintptr(unsafe.Pointer(&pt)))
					if ok == 0 {
						continue
					}
					var rc win32.RECT
					if okRect, _ := win32.GetWindowRect(w.petHwnd, &rc); okRect == 0 {
						continue
					}
					cx := float64(rc.Left+rc.Right) * 0.5
					cy := float64(rc.Top+rc.Bottom) * 0.45
					dx := float64(pt.X) - cx
					dy := float64(pt.Y) - cy
					dist := math.Hypot(dx, dy)
					if dist <= petGazeRadiusPx {
						if !wasInRange || math.Abs(float64(pt.X-lastX)) >= 3 || math.Abs(float64(pt.Y-lastY)) >= 3 {
							wasInRange = true
							lastX, lastY = pt.X, pt.Y
							nx := math.Max(-1, math.Min(1, dx/petGazeRadiusPx))
							ny := math.Max(-1, math.Min(1, dy/petGazeRadiusPx))
							w.engine.BroadcastPetEvent("pet_cursor", map[string]any{
								"inRange": true,
								"nx":      nx,
								"ny":      ny,
							})
						}
					} else if wasInRange {
						wasInRange = false
						w.engine.BroadcastPetEvent("pet_cursor", map[string]any{"inRange": false})
					}
				}
			}
		}()
	})
}

func (w *mainHostWindow) hidePetWindow() {
	w.petVisible = false
	w.pendingPetShow = false
	if w.petHwnd != 0 {
		win32.ShowWindow(w.petHwnd, win32.SW_HIDE)
	}
}

func (w *mainHostWindow) destroyPetWindow() {
	w.petVisible = false
	w.petStopOnce.Do(func() {
		if w.petWatchStop != nil {
			close(w.petWatchStop)
		}
	})
	if w.petController != nil {
		w.petController.Close()
		w.petController.Release()
		w.petController = nil
	}
	if w.petView != nil {
		w.petView.Release()
		w.petView = nil
	}
	if w.petHwnd != 0 {
		petWindows.Delete(w.petHwnd)
		win32.DestroyWindow(w.petHwnd)
		w.petHwnd = 0
	}
}

func showFatalError(title, msg string) {
	_, _ = win32.MessageBox(0, win32.StrToPwstr(msg), win32.StrToPwstr(title), win32.MB_OK|win32.MB_ICONERROR)
}

func openFolderInExplorer(dir string) error {
	if strings.TrimSpace(dir) == "" {
		return errors.New("数据目录为空")
	}
	return exec.Command("explorer.exe", dir).Start()
}
