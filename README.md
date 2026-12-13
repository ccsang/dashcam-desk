# Dashcam Desk

**English** | [简体中文](README.zh-CN.md)

[![CI](https://github.com/ccsang/dashcam-desk/actions/workflows/ci.yml/badge.svg)](https://github.com/ccsang/dashcam-desk/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**Dashcam Desk** is a local-first desktop workbench for organizing dashcam footage, aligning multi-clip timelines, extracting frame-accurate evidence, and exporting standardized case packages through an extensible plugin system.

---

## Why Dashcam Desk?

- **Read-only source media, local-first storage**: Indexes dashcam videos, photos, and daily GPS tracks recursively without modifying your SD card or original footage. Drafts, review states, and plugin configurations live in local SQLite (`media-index.sqlite` and `plugins.sqlite`).
- **Seamless multi-clip timeline & frame capture**: Automatically stitches adjacent `Event/` and `Normal/` segments from the same incident, supports single-frame stepping, and captures before, during, and after evidence frames plus a trimmed clip.
- **Pluggable architecture**: Device rules, export format specs, reverse geocoding, license plate OCR, AI visual judgment, and platform submission adapters all run behind explicit capability contracts ([lib/plugins/contracts.ts](lib/plugins/contracts.ts)).
- **Sandboxed & signed plugin ecosystem**: Community plugins run inside an isolated QuickJS WASM sandbox ([lib/plugins/recipe-sandbox.ts](lib/plugins/recipe-sandbox.ts)), while controlled native extensions use Ed25519 signature verification and activation-code licensing ([https://plugins.xxstudio.xyz](https://plugins.xxstudio.xyz)).

---

## Screenshots

### 1. Case Library
Browse indexed events, search by plate or road name, filter by review or export status, and launch reviews directly.

![Case Library](docs/images/en/case-library.png)

### 2. Review Workbench
Synchronized video player on the left, before / during / after evidence frame cards in the middle, and plate / violation / GPS-location review form on the right.

![Review Workbench](docs/images/en/review-workbench.png)

### 3. In-App Plugin Market
Browse built-in adapters, import local `.zip` community plugins, subscribe to signed HTTPS catalogs, activate licensed extensions, and manage per-plugin secrets (`0600` private storage).

![In-App Plugin Market](docs/images/en/plugin-market.png)

### 4. Official Plugin Portal
Inspect officially signed packages and submit license applications online at [https://plugins.xxstudio.xyz](https://plugins.xxstudio.xyz).

![Official Plugin Portal](docs/images/en/plugin-portal.png)

---

## User Guide (4-Step Workflow)

1. **Import a dashcam folder**: Click **Import** in the Case Library and select your dashcam card or local folder. Source files stay strictly read-only. If a clip lacks reliable filename or EXIF timestamps (such as `.mov`), use **Calibrate Video Clock** to anchor the start time from a visible frame timestamp.
2. **Filter & pick a case**: Search by license plate, road name, or status (`Pending`, `Ready`, `Exported`) and click a row to enter the Review Workbench.
3. **Review timeline, plate, GPS, and location**:
   - Step through the continuous timeline and capture **Before**, **During**, and **After** frames using **Use Current Frame**.
   - Run **Re-recognize** or draw a region box to recognize license plates (Apple Vision / HyperLPR3 / ONNX), or enter the plate manually.
   - Confirm GPS track points and look up nearby roads or intersections via Apple CoreLocation or Amap.
4. **Export or submit**: Choose the target export profile in the bottom bar and click **Confirm & Export** to write the standardized video clip, three evidence frames, and report summary locally. If an external `platform.transport@1` plugin is installed and activated, you can submit directly from the workbench or jobs panel.

---

## Installation & Running

### Prebuilt Desktop Releases (Recommended)

Download the installer or portable archive from [GitHub Releases](https://github.com/ccsang/dashcam-desk/releases):

- **macOS (`darwin-arm64` / `darwin-amd64`)** and **Windows (`win32-amd64`)** release packages bundle the required **Node.js** runtime and a minimal static **FFmpeg** binary, and use built-in EXIF/MP4 metadata parsers — **no manual Node.js, FFmpeg, FFprobe, or ExifTool installation is needed**.
- The Windows NSIS installer defaults to `D:\Dashcam Desk` when a writable `D:` drive is present (or lets you pick any drive), and the `-portable.zip` stores data and exports in a sibling folder without filling `C:`.
- License plate OCR on macOS works out of the box via Apple Vision; on Windows it is optional (manual input or installable via plugins).

### Source Development Prerequisites

- **macOS** or **Windows (x64)** desktop client (`desktop/mygo`), with macOS additionally supporting Apple Vision OCR and Apple CoreLocation reverse geocoding.
- **Node.js** `>= 22.19.0` + **pnpm** (`11.x`)
- **Go** `>= 1.27` (for building and running `desktop/mygo`)
- **FFmpeg** (only needed when developing directly from source without bundled release binaries):
  - macOS: `brew install ffmpeg`
  - Windows: `winget install Gyan.FFmpeg`
- *(Optional)* Dedicated Python `3.12` environment for local HyperLPR3 plate OCR (release users can use optional recognition plugins instead):
  ```sh
  python3.12 -m venv .data/hyperlpr-venv
  .data/hyperlpr-venv/bin/python -m pip install -r requirements-plate.txt
  ```

### Option A: Local Web Workbench (Development)

```sh
pnpm install --frozen-lockfile
cp .env.example .env.local
pnpm dev
```

Or run the compiled local server:

```sh
pnpm build:local
pnpm start
```

> **Note**: Full Plugin Market management and native macOS playback require launching through the **MyGo native desktop client** below.

### Option B: Build & Package the MyGo Desktop App (macOS)

```sh
pnpm install --frozen-lockfile
pnpm build:local
pnpm desktop:package
```

For production builds with code signing and an optional existing shared database:

```sh
ACCIDANT_MAC_SIGN_IDENTITY="<Signing Identity>" \
  node desktop/mygo/package.mjs --production <output-dir>
```

You can also bind an existing SQLite index via `--shared-database /path/to/media-index.sqlite`. See [docs/desktop-signing.md](docs/desktop-signing.md) for certificate setup and permission preservation.

---

## Environment Variables (`.env.local`)

All variables in [.env.example](.env.example) are optional:

| Variable | Purpose | Default / Notes |
| --- | --- | --- |
| `AMAP_WEB_SERVICE_KEY` | Enables Amap road & intersection lookup (`geo.provider@1`) | Optional; can also be configured inside Plugin settings |
| `GEMINI_API_KEY` | Enables user-triggered AI visual judgment (`analysis.judgment@1`) | Only called when you explicitly click the AI assist button |
| `GEMINI_MODEL` | Gemini model ID | `gemini-3.8-flash` |
| `REVIEW_AI_PROVIDER` | AI backend (`gemini` or `magpie`) | `gemini` |
| `REVIEW_AI_MODEL` | Model override for Magpie gateway | e.g. `auto/gemini-3.8-flash` |
| `MAGPIE_BASE_URL` | Local OpenAI-compatible AI gateway URL | `http://127.0.0.1:3425/v1` |
| `MAGPIE_API_KEY` | API key for the optional Magpie gateway | Optional |
| `HYPERLPR_PYTHON` | Python executable with `hyperlpr3` installed | `.data/hyperlpr-venv/bin/python` |

---

## Plugin System & Official Market

### Extension Points

| Contract | Role | Built-in Providers |
| --- | --- | --- |
| `source.device@1` | Dashcam folder layout, filename timestamps & GPS `.dat` parser | `builtin.source.vantrue`, `builtin.source.generic` |
| `platform.material@1` | Export limits (max bytes, fps, duration, codec, coordinates, summary) | `builtin.platform.offline` |
| `platform.transport@1` | External submission & receipt sync adapter | Installed via market or controlled plugins |
| `geo.provider@1` | Reverse geocoding & nearby road/intersection search | `builtin.geo.apple`, `builtin.geo.amap` |
| `plate.recognizer@1` | Multi-stage license plate recognition | `builtin.plate.apple-vision`, `builtin.plate.hyperlpr3`, `builtin.plate.aux-onnx` |
| `analysis.judgment@1` | Optional cloud behavior judgment | `builtin.judgment.gemini` |

### Community vs. Controlled Plugins

- **Community plugins (`runtime: "quickjs-wasm"`)**: Execute inside an isolated QuickJS WASM worker with no filesystem or shell access, domain allowlisting (SSRF-guarded), bounded image crop access, and explicit permission prompts. Import `.zip` packages or add read-only signed HTTPS catalog sources in the **Plugins** tab.
- **Controlled signed plugins (`runtime: "trusted-signed"`)**: Native adapters requiring system access or restricted third-party endpoints are not bundled in the open-source repo. They require Ed25519 signature verification (`xxstudio-official-2026`) and an approved activation code.

### Requesting & Activating a Controlled Plugin

1. Visit the official plugin portal at **[https://plugins.xxstudio.xyz](https://plugins.xxstudio.xyz)** (or click **Activate** inside the desktop app and choose to apply for authorization).
2. Select the target plugin, enter your contact details and intended use, and submit the application.
3. Once approved, open **Plugins -> Online Catalog** in the MyGo desktop app, make sure `https://plugins.xxstudio.xyz/catalog.json` is enabled, click **Check for Updates**, and enter your activation code to install and enable the package.

---

## Repository Layout

```text
├── app/                # Next/Vinext pages & global styles
├── components/         # React UI (Library, Review Workbench, Plugin Market, Statistics)
├── config/             # Local violation taxonomy rules
├── desktop/
│   ├── mygo/           # Go WKWebView native macOS shell, bridge, AVPlayer & packager
│   └── shared/         # Shared profile isolation, recovery drafts & test network guard
├── docs/               # Desktop signing guide & localized screenshots (en / zh)
├── hooks/              # Client-side React hooks (video readiness, UI state)
├── lib/
│   ├── export/         # FFmpeg clip cutting, bitrate/size budget & SSIM quality retry
│   ├── history/        # SQLite case history, exports & preview readers
│   ├── matcher/        # Photo-to-video alignment & multi-segment context chaining
│   ├── media/          # Filename timestamps, EXIF & daily GPS track interpolation
│   ├── plugins/        # Contracts, QuickJS sandbox, Ed25519 verifier, catalog & v3 store
│   ├── recognition/    # Plate OCR pipeline, tracking, road lookup & AI judgment
│   ├── review/         # Draft persistence, evidence validation & catalog lookup
│   ├── scanner/        # Read-only directory scanner
│   ├── storage/        # SQLite media index (v7 schema) & 0600 private file helpers
│   ├── submission/     # Serial submission queue, chunked upload & receipt sync
│   └── tasks/          # Background task & archive lifecycle
├── local/              # Standalone Node HTTP server & index recovery entrypoints
├── plugins/builtin/    # Built-in adapters registered at build time
├── scripts/            # Build helpers, macOS Swift/Python OCR scripts & signing tools
└── tests/              # Node test runner suite (unit & FFmpeg/SQLite integration tests)
```

---

## Command Reference

| Command | Description |
| --- | --- |
| `pnpm dev` | Start Vite/Vinext dev server |
| `pnpm build:local` | Build client bundle, `dist/local/server.mjs`, `recover.mjs`, and `recipe-worker.mjs` |
| `pnpm start` | Start the compiled standalone local server |
| `pnpm desktop:package` | Build and package the MyGo macOS `.app` (`desktop/mygo/package.mjs`) |
| `pnpm typecheck` | Run `tsc --noEmit` |
| `pnpm test` | Run all Node unit & integration tests (`tests/**/*.test.ts`) |
| `(cd desktop/mygo && go test -count=1 ./...)` | Run Go desktop bridge & launcher tests |
| `pnpm lint` / `pnpm format` | Run `oxlint` / `oxfmt` |

---

## Documentation & License

- [Contributing & Maintainer Guide](CONTRIBUTING.md)
- [Security Policy](SECURITY.md)
- [macOS Desktop Signing Guide](docs/desktop-signing.md)
- Released under the [MIT License](LICENSE).
