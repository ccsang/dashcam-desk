# 证据台

[English](README.md) | **简体中文**

[![CI](https://github.com/ccsang/dashcam-desk/actions/workflows/ci.yml/badge.svg)](https://github.com/ccsang/dashcam-desk/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**证据台** 是一款本地优先的行车记录仪素材整理、连续时间轴对齐、证据复核与标准化导出桌面工作台，原始素材全程只读，基于 [MIT 协议](LICENSE) 开源。

## 界面预览

![案件库](docs/images/zh/case-library.png)
![研判工作台](docs/images/zh/review-workbench.png)
![插件市场](docs/images/zh/plugin-market.png)
![官方插件申请门户](docs/images/zh/plugin-portal.png)

## 下载与安装

可直接从 [GitHub Releases](https://github.com/ccsang/dashcam-desk/releases) 下载内置 Node.js 与精简 FFmpeg 的开箱即用安装包：

- **macOS（Apple 芯片，M1–M4）**：`dashcam-desk-v*-macOS-Apple-Silicon.dmg`（或 `.zip`）
- **macOS（Intel 芯片）**：`dashcam-desk-v*-macOS-Intel.dmg`（或 `.zip`）
- **Windows（64 位）**：`dashcam-desk-v*-Windows-x64-Setup.exe`（安装版）或 `dashcam-desk-v*-Windows-x64-Portable.zip`（便携版）

官方签名插件目录与授权申请入口：[https://plugins.xxstudio.xyz](https://plugins.xxstudio.xyz)。

## 本地开发

依赖环境：Node.js `>= 22.19`、pnpm `11.x`、Go `>= 1.27` 与 `ffmpeg`。可选环境变量见 [.env.example](.env.example)。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

全部构建、测试与打包命令见 [package.json](package.json)（`pnpm typecheck`、`pnpm test`、`pnpm build:local`、`pnpm test:local`、`pnpm desktop:package`），插件能力契约定义见 [lib/plugins/contracts.ts](lib/plugins/contracts.ts)。

## 安全与开源协议

- [安全策略](SECURITY.md)
- [MIT License](LICENSE)
