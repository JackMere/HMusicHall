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

- **Windows 安装向导（推荐，可自定义安装目录）**：[下载 `HMusicHall-v1.2.0-Setup-windows-x64.exe`](https://github.com/JackMere/HMusicHall/releases/download/v1.2.0/HMusicHall-v1.2.0-Setup-windows-x64.exe)
  - 安装时自由选择目标文件夹（如 `D:\HMusicHall`），内置 `Uninstall.exe` 与开始菜单/桌面快捷方式。
  - **零系统盘用户目录污染**：全部歌曲数据库、歌词/封面缓存、WebView2 缓存与账号凭据均独立保存在 `<安装目录>\data` 中，不再写入 `%APPDATA%` 或 `%TEMP%`。
- **便携免安装压缩包**：[下载 `HMusicHall-v1.2.0-windows-x64-portable.zip`](https://github.com/JackMere/HMusicHall/releases/download/v1.2.0/HMusicHall-v1.2.0-windows-x64-portable.zip)（解压后运行 `H音乐厅.exe`，同样把数据保存于同级 `data\` 目录）
- **发布页与 SHA256 校验**：[GitHub Releases Latest](https://github.com/JackMere/HMusicHall/releases/latest)（支持 Windows 10/11 x64，首次运行若遇 SmartScreen 拦截请先核对校验和后选择“仍要运行”）

---

## 界面预览

| 709 通道 3D 声场反应堆 & 声场投影歌词 | 定制「嘉禾」KuroCat 2.5D 透明桌面萌猫 |
| :---: | :---: |
| ![3D 声场反应堆与投影歌词](docs/assets/hmusic/reactor-3d.png) | ![定制嘉禾 2.5D 透明桌面萌猫](docs/assets/hmusic/djcat-pet.png) |

---

## 核心特性

1. **全新「H音乐厅」视觉与自定义品牌图标**
   - 重新设计桌面应用界面与暗色声学控制台风格，配套定制声波音乐厅 `H` 徽标与系统托盘图标（`build/icon.*`、`build/tray.*`、`native/internal/appmeta`）。
2. **直接集成华为音乐音源**
   - 内置华为音乐账号登录、扫码授权、推荐歌单/搜索、播放与音质选择流程，所有敏感凭据仅在本地私有目录存储，不纳入版本库。
3. **709 通道极光全息 3D 声场（WebGL 透视投影歌词）**
   - 借鉴反应式音频能量场思路，构建与封面极光主题实时联动的 709 通道三维控制棒声场阵列（`native/cmd/hmusic/web/reactor3d.js`）。
   - 采用 3D 斜切金属底盘、定向光照阳极氧化双段立柱与光学导管核心，支持鼠标拖拽 360° 观察、滚轮缩放、视角预设切换（标准 / 低空漫游 / 正顶俯瞰）及「自动环绕」演示。
   - 使用 2048×1024 WebGL 透视纹理将同步歌词与进度微光线条无锯齿投影至声场上方，并在低仰角时自适应倾角确保多角度清晰可读。
4. **定制「嘉禾」KuroCat 2.5D 透明无边框桌面萌猫**
   - 致敬并改造自 [chanke17/KuroCat](https://github.com/chanke17/KuroCat)（MIT License），按真实橘白猫「嘉禾」特征定制外观：M 字额纹、橄榄黄瞳、左嘴角小雀斑、左前臂焦糖橘袖斑与环纹长尾。
   - **平时无碟更像小猫**：未播放音乐时 DJ 打碟台与耳机自动收起；支持**自动 / 端坐 / 揣手 / DJ打碟 / 睡觉** 5 种生活形态、歪头杀、瞳孔缩放、摸头撒娇、戳鼻打喷嚏、连戳肚子生气、投喂小鱼干、红点激光逗猫、拎后颈拖窗及猛晃眩晕。
   - 运行在独立透明无边框置顶窗口（`360×320`），支持宠物窗周边约 `440px` 限定半径内的指针眼神跟随与悬浮快捷按钮。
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

# 打包 Windows 桌面端与原生安装包（输出至 out/native/hmusic/win32-x64/HMusicHall-Setup.exe 与 Uninstall.exe）
go run ./cmd/tinglan-tool hmusic
go run ./cmd/tinglan-tool hmusic-installer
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
