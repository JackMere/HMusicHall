<div align="center">
  <img src="build/icon.png" alt="H音乐厅 Logo" width="108" height="108" />
  <h1>H音乐厅 · HMusicHall</h1>
  <p>基于 Go + WebView2 的轻量级 Windows 原生桌面音乐播放器</p>
  <p>
    <strong>华为音乐直连</strong> ·
    <strong>709 通道 3D 声场反应堆（表面投影歌词）</strong> ·
    <strong>KuroCat 2.5D 透明桌面 DJ 萌猫</strong> ·
    <strong>系统托盘常驻 &amp; 迷你小窗</strong>
  </p>
</div>

> **免责声明 / Disclaimer**：本项目仅作为个人技术学习与开源桌面音频可视化实验项目，遵循 `AGPL-3.0-only` 协议开源（并包含 `MIT` 协议衍生组件）。代码开源不代表获得华为音乐服务、接口、商标或任何音频版权内容的官方授权或背书。使用前请阅读 [docs/DISCLAIMER.md](docs/DISCLAIMER.md)。

---

## 快速下载（Windows x64）

- **单文件直装版（双击即用）**：[下载 `HMusicHall-v1.0.0-windows-x64.exe`](https://github.com/JackMere/HMusicHall/releases/download/v1.0.0/HMusicHall-v1.0.0-windows-x64.exe)
- **便携压缩包（含 `H音乐厅.exe` 与完整开源协议声明）**：[下载 `HMusicHall-v1.0.0-windows-x64-portable.zip`](https://github.com/JackMere/HMusicHall/releases/download/v1.0.0/HMusicHall-v1.0.0-windows-x64-portable.zip)
- **发布页与 SHA256 校验**：[GitHub Releases Latest](https://github.com/JackMere/HMusicHall/releases/latest)（支持 Windows 10/11 x64，首次运行若遇 SmartScreen 拦截请先核对校验和后选择“仍要运行”）

---

## 界面预览

| 709 通道 3D 声场反应堆 & 声场投影歌词 | KuroCat 2.5D 透明桌面 DJ 萌猫 |
| :---: | :---: |
| ![3D 声场反应堆与投影歌词](docs/assets/hmusic/reactor-3d.png) | ![KuroCat 2.5D 透明桌面 DJ 萌猫](docs/assets/hmusic/djcat-pet.png) |

---

## 核心特性

1. **全新「H音乐厅」视觉与自定义品牌图标**
   - 重新设计桌面应用界面与暗色声学控制台风格，配套定制声波音乐厅 `H` 徽标与系统托盘图标（`build/icon.*`、`build/tray.*`、`native/internal/appmeta`）。
2. **直接集成华为音乐音源**
   - 内置华为音乐账号登录、扫码授权、推荐歌单/搜索、播放与音质选择流程，所有敏感凭据仅在本地私有目录存储，不纳入版本库。
3. **709 通道 3D 声场反应堆（声场表面实时投影大号歌词）**
   - 借鉴反应式音频能量场思路，构建 709 通道三维控制棒声场阵列（`native/cmd/hmusic/web/reactor3d.js`）。
   - 支持鼠标拖拽旋转视角、滚轮缩放、视角重置，并将高对比度大号歌词直接投影在声场表面随音频律动。
4. **KuroCat 2.5D 透明无边框桌面 DJ 萌猫桌宠**
   - 致敬并改造自 [chanke17/KuroCat](https://github.com/chanke17/KuroCat)（MIT License），融合橘白猫 DJ 造型与打碟交互。
   - 运行在独立透明无边框置顶窗口（`360×320`），去除冗余边框与播放框干扰，支持随音乐节奏律动、打碟动作、头部随动与悬浮控制。
5. **10 段均衡器与 32 段实时 FFT 频谱**
   - 原生音频引擎集成 10 段 EQ 调音台与 32 段实时 FFT 频谱分析，直接驱动主界面与 3D 声场 / 桌面萌猫同步响应。
6. **Windows 无边框宿主、系统托盘常驻与迷你小窗模式**
   - 自绘无边框窗口控制栏（彻底消除 Windows 默认外边框违和感）。
   - 关闭主窗口时自动隐藏至系统托盘常驻后台（右键托盘菜单支持快速显示、切换播放、打开/隐藏萌猫桌宠或彻底退出）。
   - 支持紧凑置顶迷你播放小窗模式，兼顾日常办公与听歌体验。

---

## 本地构建与运行（Windows）

### 环境要求
- Windows 10 / 11（已安装 Microsoft Edge WebView2 Runtime）
- Go 1.24+（需开启 `CGO_ENABLED=1` 并配备 MinGW-w64 / GCC 工具链以编译 Windows 原生宿主与音频依赖）

### 验证与构建命令

在仓库 `native` 目录下执行：

```powershell
$env:CGO_ENABLED = "1"

# 静态检查与全部 Go 单元测试
go vet ./...
go test ./... -count=1 -timeout 180s

# 打包 Windows 桌面端可执行文件（输出至 out/native/hmusic/win32-x64/H音乐厅.exe）
go run ./cmd/tinglan-tool hmusic
```

> 仅预览前端页面与无凭据隔离调试时，可执行独立网页服务模式进行本地调试（请勿将本地 `.local` 或凭据文件提交到仓库）。

---

## 目录说明

- `native/cmd/hmusic/`：H音乐厅桌面端主入口、Win32 无边框/托盘/透明桌宠宿主、本地服务及前端界面（`web/reactor3d.js`、`web/kurocat/`、`web/kurocat_dj.js`）
- `native/internal/`：音频播放引擎、10 段 EQ、32 段频谱分析、华为音源适配与公共元数据
- `native/cmd/tinglan-tool/`：Windows 打包与图标资源构建工具
- `build/`：应用图标与托盘图标生成资源
- `docs/`：免责声明、接口与验证说明及文档预览图（`docs/assets/hmusic/`）

---

## 致谢与开源协议

- **上游项目**：基于 [talongao/tinglan](https://github.com/talongao/tinglan) 二次开发，整仓沿用 **GNU Affero General Public License v3.0 (`AGPL-3.0-only`)**，详见 [LICENSE](LICENSE) 与 [NOTICE](NOTICE)。
- **桌面萌猫组件**：2.5D 桌面 DJ 小猫渲染与骨骼形态参考并改造自 [chanke17/KuroCat](https://github.com/chanke17/KuroCat)（`MIT License`，Copyright (c) 2026 chanke17），完整许可保留于 [`native/cmd/hmusic/web/kurocat/LICENSE`](native/cmd/hmusic/web/kurocat/LICENSE)。
