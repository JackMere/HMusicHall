//go:build windows

package wininstall

import (
	"syscall"
	"unsafe"
)

const (
	WS_OVERLAPPEDWINDOW = 0x00CF0000
	WS_CAPTION          = 0x00C00000
	WS_SYSMENU          = 0x00080000
	WS_MINIMIZEBOX      = 0x00020000
	WS_VISIBLE          = 0x10000000
	WS_CHILD            = 0x40000000
	WS_TABSTOP          = 0x00010000
	WS_DISABLED         = 0x08000000
	WS_EX_CLIENTEDGE    = 0x00000200

	BS_PUSHBUTTON   = 0x00000000
	BS_DEFPUSHBUTTON = 0x00000001
	BS_AUTOCHECKBOX = 0x00000003
	ES_AUTOHSCROLL  = 0x00000080
	SS_LEFT         = 0x00000000
	SS_NOPREFIX     = 0x00000080

	BM_GETCHECK = 0x00F0
	BM_SETCHECK = 0x00F1
	BST_CHECKED = 0x0001

	EN_CHANGE  = 0x0300
	BN_CLICKED = 0

	WM_CREATE         = 0x0001
	WM_DESTROY        = 0x0002
	WM_CLOSE          = 0x0010
	WM_SETFONT        = 0x0030
	WM_GETICON        = 0x007F
	WM_SETICON        = 0x0080
	WM_PAINT          = 0x000F
	WM_COMMAND        = 0x0111
	WM_CTLCOLORSTATIC = 0x0138
	WM_APP            = 0x8000

	PBM_SETRANGE32 = 0x0406
	PBM_SETPOS     = 0x0402

	SW_SHOW        = 5
	SW_HIDE        = 0
	CW_USEDEFAULT  = 0x80000000
	COLOR_BTNFACE  = 15
	TRANSPARENT_BK = 1
	LOGPIXELSY     = 90
	FW_NORMAL      = 400
	FW_SEMIBOLD    = 600
	DEFAULT_CHARSET = 1

	MB_OK              = 0x00000000
	MB_ICONERROR       = 0x00000010
	MB_ICONINFORMATION = 0x00000040

	ICON_SMALL = 0
	ICON_BIG   = 1
	SM_CXSCREEN = 0
	SM_CYSCREEN = 1

	ICC_PROGRESS_CLASS = 0x00000020
)

var (
	User32   = syscall.NewLazyDLL("user32.dll")
	Gdi32    = syscall.NewLazyDLL("gdi32.dll")
	Comctl32 = syscall.NewLazyDLL("comctl32.dll")

	procSetProcessDPIAware   = User32.NewProc("SetProcessDPIAware")
	procInitCommonControlsEx = Comctl32.NewProc("InitCommonControlsEx")
	procGetModuleHandleW     = kernel32DLL.NewProc("GetModuleHandleW")
	procLoadIconW            = User32.NewProc("LoadIconW")
	procLoadCursorW          = User32.NewProc("LoadCursorW")
	procRegisterClassExW     = User32.NewProc("RegisterClassExW")
	procCreateWindowExW      = User32.NewProc("CreateWindowExW")
	procDefWindowProcW       = User32.NewProc("DefWindowProcW")
	procShowWindow           = User32.NewProc("ShowWindow")
	procUpdateWindow         = User32.NewProc("UpdateWindow")
	procDestroyWindow        = User32.NewProc("DestroyWindow")
	procEnableWindow         = User32.NewProc("EnableWindow")
	procGetMessageW          = User32.NewProc("GetMessageW")
	procTranslateMessage     = User32.NewProc("TranslateMessage")
	procDispatchMessageW     = User32.NewProc("DispatchMessageW")
	procPostQuitMessage      = User32.NewProc("PostQuitMessage")
	procPostMessageW         = User32.NewProc("PostMessageW")
	procSendMessageW         = User32.NewProc("SendMessageW")
	procGetWindowTextLengthW = User32.NewProc("GetWindowTextLengthW")
	procGetWindowTextW       = User32.NewProc("GetWindowTextW")
	procSetWindowTextW       = User32.NewProc("SetWindowTextW")
	procMessageBoxW          = User32.NewProc("MessageBoxW")
	procGetSystemMetrics     = User32.NewProc("GetSystemMetrics")
	procGetDC                = User32.NewProc("GetDC")
	procReleaseDC            = User32.NewProc("ReleaseDC")
	procBeginPaint           = User32.NewProc("BeginPaint")
	procEndPaint             = User32.NewProc("EndPaint")
	procFillRect             = User32.NewProc("FillRect")

	procGetDeviceCaps   = Gdi32.NewProc("GetDeviceCaps")
	procCreateFontW     = Gdi32.NewProc("CreateFontW")
	procCreateSolidBrush = Gdi32.NewProc("CreateSolidBrush")
	procDeleteObject    = Gdi32.NewProc("DeleteObject")
	procSetBkMode       = Gdi32.NewProc("SetBkMode")
	procSetTextColor    = Gdi32.NewProc("SetTextColor")
	procSelectObject    = Gdi32.NewProc("SelectObject")
	procTextOutW        = Gdi32.NewProc("TextOutW")
)

type WNDCLASSEXW struct {
	CbSize        uint32
	Style         uint32
	LpfnWndProc   uintptr
	CbClsExtra    int32
	CbWndExtra    int32
	HInstance     uintptr
	HIcon         uintptr
	HCursor       uintptr
	HbrBackground uintptr
	LpszMenuName  *uint16
	LpszClassName *uint16
	HIconSm       uintptr
}

type POINT struct {
	X, Y int32
}

type RECT struct {
	Left, Top, Right, Bottom int32
}

type MSG struct {
	Hwnd    uintptr
	Message uint32
	WParam  uintptr
	LParam  uintptr
	Time    uint32
	Pt      POINT
}

type PAINTSTRUCT struct {
	Hdc         uintptr
	FErase      int32
	RcPaint     RECT
	FRestore    int32
	FIncUpdate  int32
	RgbReserved [32]byte
}

type initCommonControlsExStruct struct {
	DwSize uint32
	DwICC  uint32
}

func InitUI() (hInst uintptr, hIcon uintptr) {
	_, _, _ = procSetProcessDPIAware.Call()
	icc := initCommonControlsExStruct{
		DwSize: uint32(unsafe.Sizeof(initCommonControlsExStruct{})),
		DwICC:  ICC_PROGRESS_CLASS,
	}
	_, _, _ = procInitCommonControlsEx.Call(uintptr(unsafe.Pointer(&icc)))
	hInst, _, _ = procGetModuleHandleW.Call(0)
	hIcon, _, _ = procLoadIconW.Call(hInst, 1)
	if hIcon == 0 {
		hIcon, _, _ = procLoadIconW.Call(0, 32512) // IDI_APPLICATION
	}
	return hInst, hIcon
}

func RegisterDialogClass(className string, hInst, hIcon, wndProc uintptr) error {
	cursor, _, _ := procLoadCursorW.Call(0, 32512) // IDC_ARROW
	clsPtr, _ := syscall.UTF16PtrFromString(className)
	wc := WNDCLASSEXW{
		CbSize:        uint32(unsafe.Sizeof(WNDCLASSEXW{})),
		LpfnWndProc:   wndProc,
		HInstance:     hInst,
		HIcon:         hIcon,
		HIconSm:       hIcon,
		HCursor:       cursor,
		HbrBackground: uintptr(COLOR_BTNFACE + 1),
		LpszClassName: clsPtr,
	}
	r, _, err := procRegisterClassExW.Call(uintptr(unsafe.Pointer(&wc)))
	if r == 0 {
		return err
	}
	return nil
}

func CreateUIFont(pointSize int32, weight int32) uintptr {
	hdc, _, _ := procGetDC.Call(0)
	dpi := int32(96)
	if hdc != 0 {
		if v, _, _ := procGetDeviceCaps.Call(hdc, LOGPIXELSY); v > 0 {
			dpi = int32(v)
		}
		_, _, _ = procReleaseDC.Call(0, hdc)
	}
	height := -(pointSize * dpi) / 72
	face, _ := syscall.UTF16PtrFromString("Microsoft YaHei UI")
	h, _, _ := procCreateFontW.Call(
		uintptr(height), 0, 0, 0, uintptr(weight),
		0, 0, 0, DEFAULT_CHARSET, 0, 0, 0, 0,
		uintptr(unsafe.Pointer(face)),
	)
	return h
}

func ScaleDPI(px int32) int32 {
	hdc, _, _ := procGetDC.Call(0)
	dpi := int32(96)
	if hdc != 0 {
		if v, _, _ := procGetDeviceCaps.Call(hdc, LOGPIXELSY); v > 0 {
			dpi = int32(v)
		}
		_, _, _ = procReleaseDC.Call(0, hdc)
	}
	return (px * dpi) / 96
}

func CreateDialogWindow(className, title string, w, h int32, hInst uintptr) uintptr {
	sw, _, _ := procGetSystemMetrics.Call(SM_CXSCREEN)
	sh, _, _ := procGetSystemMetrics.Call(SM_CYSCREEN)
	x := (int32(sw) - w) / 2
	y := (int32(sh) - h) / 2
	if x < 0 {
		x = 0
	}
	if y < 0 {
		y = 0
	}
	clsPtr, _ := syscall.UTF16PtrFromString(className)
	titlePtr, _ := syscall.UTF16PtrFromString(title)
	style := uintptr(WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX | WS_VISIBLE)
	hwnd, _, _ := procCreateWindowExW.Call(
		0, uintptr(unsafe.Pointer(clsPtr)), uintptr(unsafe.Pointer(titlePtr)),
		style, uintptr(x), uintptr(y), uintptr(w), uintptr(h),
		0, 0, hInst, 0,
	)
	return hwnd
}

func CreateControl(className, text string, style, exStyle uint32, x, y, w, h int32, parent uintptr, id int, hInst, font uintptr) uintptr {
	clsPtr, _ := syscall.UTF16PtrFromString(className)
	txtPtr, _ := syscall.UTF16PtrFromString(text)
	hwnd, _, _ := procCreateWindowExW.Call(
		uintptr(exStyle), uintptr(unsafe.Pointer(clsPtr)), uintptr(unsafe.Pointer(txtPtr)),
		uintptr(style), uintptr(x), uintptr(y), uintptr(w), uintptr(h),
		parent, uintptr(id), hInst, 0,
	)
	if hwnd != 0 && font != 0 {
		_, _, _ = procSendMessageW.Call(hwnd, WM_SETFONT, font, 1)
	}
	return hwnd
}

func DefWindowProc(hwnd uintptr, msg uint32, wp, lp uintptr) uintptr {
	r, _, _ := procDefWindowProcW.Call(hwnd, uintptr(msg), wp, lp)
	return r
}

func RunMessageLoop() {
	var msg MSG
	for {
		ret, _, _ := procGetMessageW.Call(uintptr(unsafe.Pointer(&msg)), 0, 0, 0)
		if int32(ret) <= 0 {
			break
		}
		_, _, _ = procTranslateMessage.Call(uintptr(unsafe.Pointer(&msg)))
		_, _, _ = procDispatchMessageW.Call(uintptr(unsafe.Pointer(&msg)))
	}
}

func GetWindowText(hwnd uintptr) string {
	n, _, _ := procGetWindowTextLengthW.Call(hwnd)
	if n == 0 {
		return ""
	}
	buf := make([]uint16, n+1)
	_, _, _ = procGetWindowTextW.Call(hwnd, uintptr(unsafe.Pointer(&buf[0])), n+1)
	return syscall.UTF16ToString(buf)
}

func SetWindowText(hwnd uintptr, text string) {
	p, _ := syscall.UTF16PtrFromString(text)
	_, _, _ = procSetWindowTextW.Call(hwnd, uintptr(unsafe.Pointer(p)))
}

func EnableWindow(hwnd uintptr, enable bool) {
	v := uintptr(0)
	if enable {
		v = 1
	}
	_, _, _ = procEnableWindow.Call(hwnd, v)
}

func ShowWindow(hwnd uintptr, cmd int32) {
	_, _, _ = procShowWindow.Call(hwnd, uintptr(cmd))
}

func UpdateWindow(hwnd uintptr) {
	_, _, _ = procUpdateWindow.Call(hwnd)
}

func DestroyWindow(hwnd uintptr) {
	_, _, _ = procDestroyWindow.Call(hwnd)
}

func PostQuitMessage(code int32) {
	_, _, _ = procPostQuitMessage.Call(uintptr(code))
}

func PostMessage(hwnd uintptr, msg uint32, wp, lp uintptr) {
	_, _, _ = procPostMessageW.Call(hwnd, uintptr(msg), wp, lp)
}

func SendMessage(hwnd uintptr, msg uint32, wp, lp uintptr) uintptr {
	r, _, _ := procSendMessageW.Call(hwnd, uintptr(msg), wp, lp)
	return r
}

func IsChecked(hwnd uintptr) bool {
	return SendMessage(hwnd, BM_GETCHECK, 0, 0) == BST_CHECKED
}

func SetChecked(hwnd uintptr, checked bool) {
	v := uintptr(0)
	if checked {
		v = BST_CHECKED
	}
	SendMessage(hwnd, BM_SETCHECK, v, 0)
}

func ShowMessageBox(owner uintptr, title, text string, flags uint32) {
	tPtr, _ := syscall.UTF16PtrFromString(title)
	mPtr, _ := syscall.UTF16PtrFromString(text)
	_, _, _ = procMessageBoxW.Call(owner, uintptr(unsafe.Pointer(mPtr)), uintptr(unsafe.Pointer(tPtr)), uintptr(flags))
}

func DrawBanner(hwnd uintptr, title, subtitle string, titleFont, subFont uintptr, height int32) {
	var ps PAINTSTRUCT
	hdc, _, _ := procBeginPaint.Call(hwnd, uintptr(unsafe.Pointer(&ps)))
	if hdc == 0 {
		return
	}
	defer procEndPaint.Call(hwnd, uintptr(unsafe.Pointer(&ps)))

	bgRect := RECT{Left: 0, Top: 0, Right: ps.RcPaint.Right + 2000, Bottom: height}
	brush, _, _ := procCreateSolidBrush.Call(0x00221810) // BGR dark navy (#101822)
	if brush != 0 {
		_, _, _ = procFillRect.Call(hdc, uintptr(unsafe.Pointer(&bgRect)), brush)
		_, _, _ = procDeleteObject.Call(brush)
	}
	accentRect := RECT{Left: 0, Top: height - ScaleDPI(3), Right: ps.RcPaint.Right + 2000, Bottom: height}
	accentBrush, _, _ := procCreateSolidBrush.Call(0x003E2AE6) // BGR crimson accent (#E62A3E)
	if accentBrush != 0 {
		_, _, _ = procFillRect.Call(hdc, uintptr(unsafe.Pointer(&accentRect)), accentBrush)
		_, _, _ = procDeleteObject.Call(accentBrush)
	}

	_, _, _ = procSetBkMode.Call(hdc, TRANSPARENT_BK)
	_, _, _ = procSetTextColor.Call(hdc, 0x00FFFFFF)
	oldFont, _, _ := procSelectObject.Call(hdc, titleFont)
	t16, _ := syscall.UTF16FromString(title)
	if len(t16) > 1 {
		_, _, _ = procTextOutW.Call(hdc, uintptr(ScaleDPI(24)), uintptr(ScaleDPI(16)), uintptr(unsafe.Pointer(&t16[0])), uintptr(len(t16)-1))
	}

	_, _, _ = procSetTextColor.Call(hdc, 0x00D0C4B8)
	_, _, _ = procSelectObject.Call(hdc, subFont)
	s16, _ := syscall.UTF16FromString(subtitle)
	if len(s16) > 1 {
		_, _, _ = procTextOutW.Call(hdc, uintptr(ScaleDPI(24)), uintptr(ScaleDPI(46)), uintptr(unsafe.Pointer(&s16[0])), uintptr(len(s16)-1))
	}
	_, _, _ = procSelectObject.Call(hdc, oldFont)
}
