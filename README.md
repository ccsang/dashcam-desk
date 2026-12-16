# Dashcam Desk

**English** | [简体中文](README.zh-CN.md)

[![CI](https://github.com/ccsang/dashcam-desk/actions/workflows/ci.yml/badge.svg)](https://github.com/ccsang/dashcam-desk/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**Dashcam Desk** is a local-first desktop workbench for organizing dashcam footage, aligning multi-clip timelines, extracting frame-accurate evidence, and exporting standardized case packages through an extensible plugin system.

## Screenshots

![Case Library](docs/images/en/case-library.png)
![Review Workbench](docs/images/en/review-workbench.png)
![In-App Plugin Market](docs/images/en/plugin-market.png)
![Official Plugin Portal](docs/images/en/plugin-portal.png)

## Download & Install

Prebuilt desktop releases are available on [GitHub Releases](https://github.com/ccsang/dashcam-desk/releases) with bundled Node.js and minimal FFmpeg runtimes:

- **macOS (Apple Silicon, M1–M4)**: `dashcam-desk-v*-macOS-Apple-Silicon.dmg` (or `.zip`)
- **macOS (Intel)**: `dashcam-desk-v*-macOS-Intel.dmg` (or `.zip`)
- **Windows (x64)**: `dashcam-desk-v*-Windows-x64-Setup.exe` (installer) or `dashcam-desk-v*-Windows-x64-Portable.zip` (portable)

Official signed plugins and license applications are hosted at [https://plugins.xxstudio.xyz](https://plugins.xxstudio.xyz).

## Development

Prerequisites: Node.js `>= 22.19`, pnpm `11.x`, Go `>= 1.27`, and `ffmpeg` in `PATH`. Optional environment variables are documented in [.env.example](.env.example).

```sh
pnpm install --frozen-lockfile
pnpm dev
```

See [package.json](package.json) for build, packaging, and test scripts (`pnpm typecheck`, `pnpm test`, `pnpm build:local`, `pnpm test:local`, `pnpm desktop:package`), and [lib/plugins/contracts.ts](lib/plugins/contracts.ts) for plugin capability contracts.

## Security & License

- [Security Policy](SECURITY.md)
- [MIT License](LICENSE)
