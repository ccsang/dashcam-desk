# 证据台（Dashcam Desk）

本地优先的行车记录仪素材整理、时间轴对齐、证据复核与插件化导出桌面应用（[MIT License](LICENSE)）。

## 核心特性

- **只读与本地优先**：递归索引行车记录仪视频、照片及配套 GPS 轨迹，原始存储卡素材全程只读；案件记录与复核草稿保存在本地 SQLite。
- **跨片段连续时间轴**：自动对齐同记录仪事件前后的连续片段，支持按帧步进检索与精准抽帧取证。
- **可插拔能力架构**（见 [lib/plugins/contracts.ts](lib/plugins/contracts.ts)）：
  - `source.device@1`：记录仪目录结构、命名时间戳与 GPS 轨迹格式适配；
  - `platform.material@1`：目标导出规格约束（视频大小上限、帧率、编码、坐标系与报告摘要）；
  - `platform.transport@1`：外部平台提交、上传与审核状态同步适配器；
  - `geo.provider@1`：逆地理编码与附近路口/地标检索（内置高德地图与 macOS 原生地理编码）；
  - `plate.recognizer@1`：车牌识别引擎（内置 Apple Vision、HyperLPR3、辅助 ONNX 与独立候选对齐）；
  - `analysis.judgment@1`：视觉行为研判辅助适配器（默认由用户显式确认后调用）。
- **签名插件市场与受控扩展**：内置与公开社区扩展可在 QuickJS 沙箱内安全运行；需要系统级能力或接入官方受审核平台服务的扩展采用 Ed25519 官方签名与激活码授权机制分发（官方插件目录：`https://plugins.xxstudio.xyz/catalog.json`）。

## 环境依赖

- macOS（MyGo WKWebView 原生客户端与 Apple Vision / 原生地址服务需要；Node 服务端核心可在类 Unix 系统运行）
- Node.js `>= 22.19.0` + `pnpm`
- Go `>= 1.27`（构建与运行 `desktop/mygo` 原生桌面壳）
- `ffmpeg`、`ffprobe`、`exiftool`：`brew install ffmpeg exiftool`

可选：本地专用 HyperLPR3 Python 环境：

```sh
python3.12 -m venv .data/hyperlpr-venv
.data/hyperlpr-venv/bin/python -m pip install -r requirements-plate.txt
.data/hyperlpr-venv/bin/python -c 'import hyperlpr3'
```

## 快速开始

### 本地开发

```sh
pnpm install --frozen-lockfile
cp .env.example .env.local
pnpm dev
```

### 构建与启动本地服务

```sh
pnpm build:local
pnpm start
```

### 构建 MyGo 原生桌面应用（macOS）

```sh
pnpm build:local
node desktop/mygo/package.mjs
```

如需正式打包发布（可绑定共享数据库并签名）：

```sh
ACCIDANT_MYGO_SIGN_IDENTITY="<Signing Identity>" \
  node desktop/mygo/package.mjs --production
```

## 插件开发与在线市场

- 第三方社区插件（`runtime: "quickjs-wasm"`）：可实现 `source.device@1`、`platform.material@1`、`geo.provider@1`、`plate.recognizer@1`，打包为 `.zip` 后通过插件市场本地导入或自定义只读 HTTPS 签名源分发。
- 官方受控插件（如特定第三方平台提交适配器）：为保障合规与安全，不随开源主仓库内置；需要使用的用户可在客户端「插件」页面向官方市场（`plugins.xxstudio.xyz`）提交申请或输入已获得的激活码启用。

## 测试与检查

```sh
pnpm typecheck
pnpm test
(cd desktop/mygo && go test -count=1 ./...)
```

## 安全与贡献

- 安全边界与漏洞反馈规范见 [SECURITY.md](SECURITY.md)。
- 贡献规范与提交要求见 [CONTRIBUTING.md](CONTRIBUTING.md)。
