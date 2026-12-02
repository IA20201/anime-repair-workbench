# 动漫修复工作台（Anime Repair & Real-CUGAN Workbench）

基于 [gpt-anime-denoise](https://github.com/CXP-2024/gpt-anime-denoise) 的界面交互与修复配方改造而成的 **Windows 本地动漫图像修复与 Real-CUGAN 超分放大工作台**。

彻底移除 Python / PyTorch / ROCm 依赖与弹窗负担，使用轻量 **Node.js + Vulkan（ncnn）** 驱动本地显卡，原生适配 **AMD 独显与核显**（以及支持 Vulkan 的 NVIDIA / Intel 显卡），支持自由组合「**仅修复**」「**仅放大**」「**修复 + 放大**」三种模式。

---

## 核心特性

- **三种模式自由切换**：
  - **仅修复（默认，1× 原尺寸）**：复现 `gpt-anime-denoise` 推荐去噪配方（BOX 预缩 → `realesrgan-x4plus-anime` 4× → Lanczos3 回缩 → Float64 L0 平滑），有效去除 GPT 生图常见的鱼鳞纹与碎片化阴影。
  - **仅放大（Real-CUGAN 2× / 3× / 4×）**：支持 `models-pro`、`models-se`、`models-nose` 与全套合法降噪档位联动，替代卡顿多弹窗的传统 GUI 工具。
  - **修复 + 放大（2× / 3× / 4×）**：先完整完成 1× 修复去噪，再交由 Real-CUGAN 放大（默认保守档，避免叠加强降噪损失细节）。
- **顺手的本地浏览器工作台**：
  - 支持拖入多图、`Ctrl+O` 选择、`Ctrl+V` 粘贴剪贴板图片。
  - 左右分割对比滑杆、全屏原图/结果快速切换（`1 / 2 / 3 / X / Z`）、滚轮缩放与拖动平移、浅色/深色/跟随系统主题。
  - 异步单队列处理：每张图在提交时**锁定参数快照**，切换模式或预设不会误重跑队列中已有的图片；关闭或刷新标签页后后台仍继续完成并自动保存到 `outputs/`。
- **零弹窗静默启动 & 本地安全隔离**：
  - 双击 `启动工具.vbs` 静默无黑框启动并打开 `http://127.0.0.1:7865/`；重复启动自动校验身份并复用已运行实例，绝不误杀其他服务或中断批处理。
  - 仅绑定本机回环地址 `127.0.0.1:7865`，所有接口校验本机 `Host`、会话 Cookie 与同源 `Origin`，图片全程不离本机。

---

## 快速开始

### 1. 环境要求

- **操作系统**：Windows 10 / 11（x64），已安装支持 Vulkan 的显卡驱动
- **运行环境**：[Node.js](https://nodejs.org/) `>= 24.5.0`（推荐 Node.js 24 LTS）

### 2. 安装依赖

首次在项目目录运行：

```bash
npm ci
```

> 后端仅依赖预编译的 `sharp`，无需安装 Python、CUDA、ROCm 或 C++ 编译器。

### 3. 启动工作台

- **推荐（无黑框静默启动）**：双击根目录的 [启动工具.vbs](启动工具.vbs) 或 [启动工具.bat](启动工具.bat)
- **命令行启动**：

```bash
npm start
```

启动后浏览器会自动打开 `http://127.0.0.1:7865/`。关闭后台服务请在页面右上角点击 **「设置 → 退出本地服务」**。

### 4. 安装 Vulkan 推理引擎（首次使用）

在页面右上角打开 **「设置」**，按需安装对应引擎（两套引擎相互独立，只用「仅修复」可只装 Real-ESRGAN，只用「仅放大」可只装 Real-CUGAN，使用「修复 + 放大」需两套齐备）：

| 引擎 | 用途 | 固定版本与官方下载 | SHA-256 | 解压目标目录 |
| :--- | :--- | :--- | :--- | :--- |
| **Real-ESRGAN** | 修复模式（`realesrgan-x4plus-anime`） | [realesrgan-ncnn-vulkan-20220424-windows.zip](https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesrgan-ncnn-vulkan-20220424-windows.zip)（约 43.4 MB） | `abc02804e17982a3be33675e4d471e91ea374e65b70167abc09e31acb412802d` | `runtime/realesrgan/` |
| **Real-CUGAN** | 放大模式（`models-pro / se / nose`） | [realcugan-ncnn-vulkan-20220728-windows.zip](https://github.com/nihui/realcugan-ncnn-vulkan/releases/download/20220728/realcugan-ncnn-vulkan-20220728-windows.zip)（约 43.8 MB） | `c6e08d46c11704b1e3a1ada9ddd591cb5005f52f132136c8633ba25def400e01` | `runtime/realcugan/` |
| **AnimeSeg**（可选） | 自动人物保护（只修背景 / 只修人物，`isnetis.onnx`） | [isnetis.onnx](https://huggingface.co/skytnt/anime-seg/resolve/main/isnetis.onnx)（约 167.9 MB） | `f15622d853e8260172812b657053460e20806f04b9e05147d49af7bed31a6e99` | `runtime/animeseg/` |

- 自动安装会通过系统代理（或 `HTTPS_PROXY` / `ALL_PROXY`）下载，严格校验固定 SHA-256 后使用 Windows 内置 `tar.exe` 解压启用。
- 如果网络不便，也可手动下载上述 ZIP 并解压到对应目录（或直接从另一台已安装好的电脑复制整个 `runtime/` 文件夹）。
- 如需使用自建 HTTPS 镜像源加速下载，可在启动前设置环境变量（仍会严格校验上述固定 SHA-256）：
  - `WAIFU_REALESRGAN_MIRROR=https://your-mirror/realesrgan-ncnn-vulkan-20220424-windows.zip`
  - `WAIFU_REALCUGAN_MIRROR=https://your-mirror/realcugan-ncnn-vulkan-20220728-windows.zip`
  - `WAIFU_ANIMESEG_MIRROR=https://your-mirror/isnetis.onnx`

---

## 模式与参数说明

### 修复模式参数

| 预设 | 预缩比例 | L0 平滑强度 (`λ`) | 说明 |
| :--- | :---: | :---: | :--- |
| **轻柔** | `80%` | `0.0006` | 保留更多细阴影与纹理 |
| **推荐（默认）** | `60%` | `0.001` | 平衡去鱼鳞纹与画面清晰度 |
| **强力** | `45%` | `0.0018` | 针对重度细碎纹理 |

- 微调区支持预缩 `25%–100%`、L0 `0`（关闭）或 `0.000001–0.02`。
- **自动人物保护（可选）**：支持「关闭 / 保护人物（只修背景）/ 只修人物（保护背景）」，可调保护强度（`10%–100%`，默认 `90%`）与边缘羽化（`0–32 px`，默认 `8 px`）；在「修复 + 放大」模式下先于 1× 阶段按人物遮罩混好再交由 Real-CUGAN 统一放大。使用 Windows DirectML（AMD 核显/独显均可 GPU 加速），不可用时自动回退 CPU。

### Real-CUGAN 放大合法参数矩阵

前端会自动按以下源码核实的合法组合联动，避免触发无效参数错误：

| 模型族 | 支持倍率 | 支持降噪档位（`-n`） | SyncGap（`-c`） |
| :--- | :--- | :--- | :--- |
| **`models-pro`**（2×/3× 默认） | `2×`, `3×` | 保守 (`-1`) / 不降噪 (`0`) / 强降噪 3× (`3`) | `0 / 1 / 2 / 3`（默认 `3`） |
| **`models-se`**（4× 自动切换） | `2×`<br/>`3×`, `4×` | `2×`: 保守 (`-1`) / 不降噪 (`0`) / 1× (`1`) / 2× (`2`) / 3× (`3`)<br/>`3× / 4×`: 保守 (`-1`) / 不降噪 (`0`) / 3× (`3`) | `0 / 1 / 2 / 3`（默认 `3`） |
| **`models-nose`** | `2×` | 仅不降噪 (`0`) | 固定 `0` |

### AMD 双设备设置建议

在 **「设置」** 中可分别为两套引擎选择 Vulkan GPU 索引、性能档位与自定义 Tile Size（`0` 表示引擎自动）：

- **AMD 核显（如 Ryzen AI 365 / Radeon 880M）**：建议使用「核显 / 自动」档位（默认 Real-ESRGAN `tile = 64`、Real-CUGAN `tile = 128`），防止大图触发 Windows WDDM TDR 驱动超时。
- **AMD 独显（如 RX 9070 GRE）**：可切换至「独显」档位（`tile = 0` 自动分块）以获得更高吞吐。
- 若推理期间触发 `device lost`，队列会**自动暂停**并提示降低 tile 后重试，避免连续冲击显卡驱动。

---

## 快捷键

| 操作 | 快捷键 |
| :--- | :--- |
| 打开图片 / 粘贴剪贴板图片 | `Ctrl+O` / `Ctrl+V` |
| 切换视图：对比 / 原图 / 结果 | `1` / `2` / `3` |
| 原图与结果快速互切 / 按住临时看原图 | `X` / `Z` |
| 按住临时查看淡红色保护区范围 | `M` |
| 适合画面 / 预览像素 100% | `F` / `0` |
| 缩放 / 平移画面 | 鼠标滚轮 / 拖动画面 |
| 切换队列上一张 / 下一张 | `←` / `→` |
| 下载当前完成结果（全尺寸 PNG） | `Ctrl+S` |

---

## 输入格式、输出命名与处理预算

- **支持输入**：静态 `PNG`、`JPEG`、`WebP`、`AVIF`、`TIFF`、`GIF`（自动处理 EXIF 方向并统一转 sRGB；动图与多页图会明确拒绝报错）。
- **透明通道**：仅修复模式逐字节保留原始 Alpha；放大模式使用双三次插值同步放大 Alpha。
- **输出与命名**：
  - 处理完成后自动原子保存到 `outputs/` 目录（格式为 PNG），重名时自动追加编号，绝不覆盖已有文件：
    - 仅修复：`<原名>-修复.png`（开启保护人物/只修人物时为 `-修复-护人.png` / `-修复-护景.png`）
    - 仅放大：`<原名>-2x.png` / `<原名>-3x.png` / `<原名>-4x.png`
    - 修复 + 放大：`<原名>-修复-2x.png`（开启保护时为 `-修复-护人-2x.png` / `-修复-护景-2x.png`）
  - 服务重启后前端队列历史会清空，已落盘至 `outputs/` 的成品文件永久保留。
- **安全预算上限**（定义见 [src/config.js](src/config.js)）：
  - 单文件上传：`≤ 64 MiB`；单边长度：`≤ 16,384 px`；队列上限：`100` 项
  - 原图：`≤ 24 MP`；修复 4× 中间图：`≤ 64 MP`；L0 工作区：`≤ 6 MP`；最终输出：`≤ 96 MP`
  - 浏览器对比视口统一使用最长边 `≤ 1,800 px` 的有界预览图防止大像素 OOM，下载与本地保存始终为全尺寸原图。

---

## 项目结构

```text
├── server.js               # 本地 HTTP 服务入口（127.0.0.1:7865）
├── 启动工具.vbs / .bat      # Windows 静默无黑框启动入口
├── src/
│   ├── config.js           # 路径、预算上限、合法模型矩阵与参数快照校验
│   ├── queue.js            # 单队列异步调度、状态机与 outputs/ 原子发布
│   ├── security.js         # Host / 会话 Cookie / 同源 Origin / HMAC 单实例校验
│   ├── engines/            # 双 Vulkan 引擎独立枚举、安全调用与固定 SHA-256 安装器
│   └── pipeline/           # sharp 预处理、可分离 BOX 预缩、Float64 FFT/L0 Worker
├── public/                 # 零构建原生 ESM 前端工作台（index.html / styles.css / *.js）
├── scripts/                # 启动复用脚本（launch.js / launch.vbs）与真机验收脚本
├── test/                   # 管线与队列单元测试
├── runtime/                # 本机安装的 Vulkan 引擎与模型（不入库）
├── outputs/                # 自动保存的成品图（不入库）
└── LICENSE                 # MIT 开源许可
```

---

## 开发与测试

```bash
# 运行单元测试（合法矩阵、预算、BOX/FFT/L0、状态机与安全发布）
npm test

# 在当前机器运行双引擎 + HTTP 端到端真机验收（需端口 7865 空闲且两套引擎已安装）
npm run test:hardware
```

---

## 致谢与许可

- 本项目基于 [MIT 许可](LICENSE)开源；工作台视觉设计、交互快捷键与修复去噪配方参考自同样采用 MIT 许可的 [CXP-2024/gpt-anime-denoise](https://github.com/CXP-2024/gpt-anime-denoise)。
- 推理引擎与模型分别来自 [nihui/realcugan-ncnn-vulkan](https://github.com/nihui/realcugan-ncnn-vulkan)、[xinntao/Real-ESRGAN](https://github.com/xinntao/Real-ESRGAN) 与 [skytnt/anime-seg](https://huggingface.co/skytnt/anime-seg)，使用时请遵守各自开源许可。
- 图像处理与 ONNX 推理基于 [sharp](https://sharp.pixelplumbing.com/) 与 [onnxruntime-node](https://onnxruntime.ai/)。
