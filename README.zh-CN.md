# 证据台

[English](README.md) | **简体中文**

[![CI](https://github.com/ccsang/dashcam-desk/actions/workflows/ci.yml/badge.svg)](https://github.com/ccsang/dashcam-desk/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**证据台** 是一款本地优先的行车记录仪素材整理、连续时间轴对齐、证据复核与标准化导出桌面工作台，基于 [MIT 协议](LICENSE) 开源。

---

## 核心特性

- **原始素材全程只读、本地优先存储**：递归扫描行车记录仪视频、照片及每日 GPS 轨迹，绝不改写存储卡原文件；复核草稿、案件状态与插件配置统一保存在本地 SQLite 数据库。
- **跨片段连续时间轴与精准抽帧**：自动拼接同一次事件前后的连续视频片段（例如紧急事件目录与常规循环录像目录的接力片段），支持逐帧前后检索与事发前、关键画面、事发后三帧截图取证。
- **彻底解耦的插件化能力架构**（接口定义见 [lib/plugins/contracts.ts](lib/plugins/contracts.ts)）：记录仪型号适配、导出规格约束、逆地理编码、多引擎车牌识别、视觉辅助研判与外部平台提交适配器均通过标准接口接入，可独立启停、排序与切换默认实现。
- **双模式签名插件市场**：社区扩展运行在隔离的沙箱工作线程中（[lib/plugins/recipe-sandbox.ts](lib/plugins/recipe-sandbox.ts)）；需要系统级能力或第三方受审核接口的官方扩展通过官方数字签名与激活码授权分发（[https://plugins.xxstudio.xyz](https://plugins.xxstudio.xyz)）。

---

## 界面预览

### 1. 案件库
按时间倒序展示已索引的行车记录仪事件，支持按车牌、地点、状态筛选，快速进入研判或直接导出成品。

![案件库](docs/images/zh/case-library.png)

### 2. 研判工作台
左侧为拼接时间轴播放器与裁剪范围条，中间展示事发前、关键画面、事发后三张关键帧卡片，右侧提供车牌识别、违法行为与时间地点三步确认表单。

![研判工作台](docs/images/zh/review-workbench.png)

### 3. 应用内插件市场
统一管理内置适配器、导入本地压缩包社区插件、订阅在线签名目录源、输入激活码解锁官方受控扩展，并单独配置各插件参数与私有密钥。

![插件市场](docs/images/zh/plugin-market.png)

### 4. 官方插件申请门户
访问 [https://plugins.xxstudio.xyz](https://plugins.xxstudio.xyz) 即可查看官方签名插件目录、在线填写申请表获取授权激活码，以及查阅客户端激活指引。

![官方插件申请门户](docs/images/zh/plugin-portal.png)

---

## 使用说明（4 步完成取证导出）

1. **导入素材目录**：在案件库右上角点击 **导入素材**，选择行车记录仪存储卡或本地拷贝文件夹。程序只读扫描视频、照片与每日 GPS 文件；若片段文件名时间不准确，可通过 **校准视频起点** 按画面水印时间校准起点。
2. **筛选并打开案件**：在案件库列表按车牌、道路或状态（待研判、待提交、已导出）筛选，点击某一行进入 **研判** 界面。
3. **时间轴取证与信息核验**：
   - 拖动或逐帧微调左侧播放器，在事发前、关键画面、事发后三张证据卡下方点击 **用当前帧替换** 锁定清晰画面。
   - 右侧支持 **重新识别** 与 **框选当前画面补识别** 自动提取车牌，也可手动填写；可切换至「举报行为」「时间地点」核验 GPS 轨迹点与附近路口名称。
4. **导出成品或提交**：在底部选择目标导出规格（默认 **仅本地导出（不限大小）**），点击 **确认资料并生成成品**，即可输出带裁剪视频、3 张证据图与摘要的标准化案件包；若安装了受控提交插件，也可一键后台上传。

---

## 安装与运行

### 桌面端安装包（推荐，开箱即用）

可直接从 [GitHub Releases](https://github.com/ccsang/dashcam-desk/releases) 下载安装：

- **macOS（`.dmg` / `.zip`）与 Windows（`setup.exe` / `-portable.zip`）正式版已内置精简运行时（Node.js + 极简 FFmpeg），且内置纯代码 EXIF / MP4 解析，无需手工安装 Node.js、FFmpeg、FFprobe 或 ExifTool**；
- **防占 C 盘**：Windows 安装器检测到可写 D 盘时默认推荐安装至 `D:\Dashcam Desk`（也可任选路径）；便携压缩包 `-portable.zip` 默认将数据与导出文件放在同级目录，不占用 C 盘系统目录；
- **车牌识别**：macOS 原生支持 Apple Vision 离线识别；Windows 基础版无需 Python 即可正常运行并支持手动填写车牌，需要自动识别可通过插件市场按需扩展。

### 源码开发依赖

- **macOS** 或 **Windows (x64)** 桌面端（均基于原生 `desktop/mygo` 壳构建；Apple Vision 识别与 Apple 地址服务仅在 macOS 可用）
- **Node.js** `>= 22.19.0` 与 **pnpm**（`11.x`）
- **Go** `>= 1.27`（用于构建与运行原生桌面壳）
- **FFmpeg**（仅源码开发时需要本机提供，可用 `scripts/build-minimal-ffmpeg.sh` 编译精简版）：
  - macOS：`brew install ffmpeg`
  - Windows：`winget install Gyan.FFmpeg`
- *（可选）* 本地 HyperLPR3 车牌识别 Python 环境：
  ```sh
  python3.12 -m venv .data/hyperlpr-venv
  .data/hyperlpr-venv/bin/python -m pip install -r requirements-plate.txt
  ```

### 方式一：本地 Web 服务开发运行

```sh
pnpm install --frozen-lockfile
cp .env.example .env.local
pnpm dev
```

或运行本地生产构建产物：

```sh
pnpm build:local
pnpm start
```

> **提示**：插件市场完整面板与原生视频播放桥梁需要通过下方的 **原生桌面客户端** 启动使用。

### 方式二：构建并打包原生桌面客户端（macOS）

```sh
pnpm install --frozen-lockfile
pnpm build:local
pnpm desktop:package
```

如需构建正式签名包（可选绑定既有共享 SQLite 数据库）：

```sh
ACCIDANT_MAC_SIGN_IDENTITY="<签名证书标识>" \
  node desktop/mygo/package.mjs --production <输出目录>
```

通过 `--shared-database /path/to/media-index.sqlite` 可安全复用已有案件库。证书配置与系统权限继承说明见 [docs/desktop-signing.md](docs/desktop-signing.md)。

---

## 环境变量说明（`.env.local`）

[.env.example](.env.example) 中的配置项全部为可选：

| 变量名 | 用途 | 默认值与说明 |
| --- | --- | --- |
| `AMAP_WEB_SERVICE_KEY` | 高德 Web 服务道路/路口检索密钥 | 可选；也建议直接在桌面端插件设置中填入，存入私有密钥库 |
| `GEMINI_API_KEY` | 启用手动点击「AI 辅助判断」时的接口密钥 | 仅当用户显式点击按钮时触发 |
| `GEMINI_MODEL` | 视觉研判模型名称 | `gemini-3.8-flash` |
| `REVIEW_AI_PROVIDER` | 研判服务路由方式 | `gemini` |
| `REVIEW_AI_MODEL` | 兼容网关下的模型覆盖名 | 可选 |
| `MAGPIE_BASE_URL` | 本地兼容网关地址 | `http://127.0.0.1:3425/v1` |
| `MAGPIE_API_KEY` | 可选网关认证密钥 | 可选 |
| `HYPERLPR_PYTHON` | 本地车牌识别 Python 解释器路径 | `.data/hyperlpr-venv/bin/python` |

---

## 插件系统与官方插件市场

### 6 个标准扩展点

| 扩展点标识 | 负责能力 | 开源仓库内置实现 |
| --- | --- | --- |
| `source.device@1` | 记录仪目录匹配、文件名时间戳与 GPS 轨迹解析 | `builtin.source.vantrue`、`builtin.source.generic` |
| `platform.material@1` | 导出规格上限（体积、帧率、时长、编码、坐标系与报告摘要） | `builtin.platform.offline` |
| `platform.transport@1` | 外部平台上传、提交与回执同步 | 通过在线市场或本地授权插件扩展 |
| `geo.provider@1` | 逆地理编码与附近路口搜索 | `builtin.geo.apple`、`builtin.geo.amap` |
| `plate.recognizer@1` | 多阶段车牌识别候选生成 | `builtin.plate.apple-vision`、`builtin.plate.hyperlpr3`、`builtin.plate.aux-onnx` |
| `analysis.judgment@1` | 可选视觉行为研判辅助 | `builtin.judgment.gemini` |

### 社区沙箱插件与官方受控插件

- **社区沙箱插件（`quickjs-wasm`）**：运行在严格受限的沙箱工作线程内，无文件系统和命令行权限，强制校验声明域名白名单、图像裁切额度与权限确认。支持在「插件 → 导入本地包」导入压缩包或添加第三方只读签名 HTTPS 目录源。
- **官方受控插件（`trusted-signed`）**：涉及特定第三方平台私有提交协议或本机高权限能力的插件不内置在开源仓库中，必须同时具备官方签名（`xxstudio-official-2026`）与审核通过后的激活码方可在本地运行。

### 申请与启用官方受控插件

1. 在浏览器打开 **[https://plugins.xxstudio.xyz](https://plugins.xxstudio.xyz)**（或在桌面端点击 **激活 → 无激活码？申请授权**）。
2. 选择需要申请的插件，填写联系方式（邮箱或微信号）与使用说明并提交。
3. 管理员审核通过并发送激活码后，在桌面客户端进入 **插件 → 在线目录**，确认已启用官方源 `https://plugins.xxstudio.xyz/catalog.json` 并点击 **检查更新**，随后点击插件右侧 **激活** 输入激活码即可安装启用（每枚激活码默认支持 2 台设备）。

---

## 目录结构导览

```text
├── app/                # 页面入口与全局样式
├── components/         # 前端界面组件（案件库、研判工作台、插件市场、统计页）
├── config/             # 本地交通违法现象分类词表配置
├── desktop/
│   ├── mygo/           # Go 原生 macOS 客户端、桥接、原生播放器与打包脚本
│   └── shared/         # 桌面环境隔离、崩溃恢复草稿与测试断网守卫
├── docs/               # 桌面签名说明文档与中英文预览截图（zh / en）
├── hooks/              # 前端状态钩子
├── lib/
│   ├── export/         # 音视频片段裁剪、体积预算控制与质量校验重试
│   ├── history/        # 历史案件读取、导出记录与预览读取
│   ├── matcher/        # 照片与视频时间对齐及跨片段上下文拼接
│   ├── media/          # 文件名时间戳、元数据与每日 GPS 轨迹插值
│   ├── plugins/        # 扩展点契约、沙箱隔离、数字验签、目录与存储
│   ├── recognition/    # 车牌识别管线、目标跟踪、道路检索与辅助研判
│   ├── review/         # 复核草稿持久化、证据校验与违章代码目录
│   ├── scanner/        # 只读素材目录扫描器
│   ├── storage/        # 本地索引库与高权限私有文件存储
│   ├── submission/     # 串行队列提交、分片上传与回执防重同步
│   └── tasks/          # 后台任务状态与归档管理
├── local/              # 本地独立服务端与数据库恢复入口
├── plugins/builtin/    # 随主仓编译哈希绑定的内置适配器
├── scripts/            # 本地构建脚本、系统视觉与地址识别辅助脚本及签名工具
└── tests/              # 单元与集成测试套件
```

---

## 常用命令速查

| 命令 | 说明 |
| --- | --- |
| `pnpm dev` | 启动本地开发服务 |
| `pnpm build:local` | 编译前端页面与本地独立服务端产物 |
| `pnpm start` | 启动已构建的本地服务 |
| `pnpm desktop:package` | 构建并打包原生 macOS 客户端应用 |
| `pnpm typecheck` | 运行类型检查 |
| `pnpm test` | 运行全量单元与集成测试 |
| `(cd desktop/mygo && go test -count=1 ./...)` | 运行原生桌面桥接与启动器单测 |
| `pnpm lint` / `pnpm format` | 代码静态检查与格式化 |

---

## 更多文档

- [维护与开发指南](CONTRIBUTING.zh-CN.md)
- [安全策略与隐私边界](SECURITY.md)
- [macOS 桌面签名与权限继承](docs/desktop-signing.md)
- 开源协议：[MIT License](LICENSE)
