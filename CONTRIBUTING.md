# Contributing & Maintainer Development Guide

**English** | [简体中文](CONTRIBUTING.zh-CN.md)

This guide documents the day-to-day development, build, testing, and release workflow for **Dashcam Desk**.

---

## 1. One-Time Local Environment Setup

Make sure the following tools are installed on macOS:

```sh
brew install node pnpm go ffmpeg exiftool
```

Requirements:
- **Node.js** `>= 22.19.0`
- **pnpm** `11.x`
- **Go** `>= 1.27`
- **ffmpeg / ffprobe / exiftool** available in `PATH`

Install JavaScript dependencies and copy the sample environment file:

```sh
pnpm install --frozen-lockfile
cp .env.example .env.local
```

---

## 2. Daily Development Workflow

### Frontend & Local Server (`app/`, `components/`, `lib/`, `vite/`)

- Fast UI iteration:
  ```sh
  pnpm dev
  ```
- Production-like local build (needed whenever changing `local/server.ts`, `plugins/builtin/**`, `lib/plugins/recipe-worker.ts`, or before packaging the desktop client):
  ```sh
  pnpm build:local
  pnpm start
  ```

### Native macOS Shell (`desktop/mygo/`)

When modifying Go code (`desktop/mygo/*.go`), `preload.js`, or testing the full WKWebView + Plugin Market experience:

```sh
pnpm build:local
pnpm desktop:package
```

By default, `node desktop/mygo/package.mjs` produces an isolated test `.app` whose profile is separated from your production data.

---

## 3. Pre-Push Verification Checklist

Before pushing to `main`, run the exact 4 checks enforced by [`.github/workflows/ci.yml`](.github/workflows/ci.yml):

```sh
pnpm typecheck
(cd desktop/mygo && go test -count=1 ./...)
pnpm test
pnpm build:local
```

Optional linter:

```sh
pnpm lint
```

---

## 4. Working with Plugins

### Built-in Adapters (`plugins/builtin/`)

All capability interfaces live in [lib/plugins/contracts.ts](lib/plugins/contracts.ts).  
If you add or edit a built-in plugin or its helper files, check [scripts/build-local.mjs](scripts/build-local.mjs) (`pluginFiles`) so `__MYGO_BUILTIN_HASHES__` includes every source file belonging to that built-in adapter.

### Community Sandbox Plugins (`quickjs-wasm`)

- Place a `manifest.json` and JavaScript entry inside a folder or `.zip` archive.
- Test locally by importing it in the desktop **Plugins -> Import Package** dialog, or add unit tests following [tests/plugin-market.test.ts](tests/plugin-market.test.ts).
- Keep all external network origins declared in `allowedOrigins`; avoid private or loopback IP literals (`publicHttpsOrigin` enforces strict HTTPS domains).

---

## 5. Repository Boundaries & Safety Rules

- **Never commit** real dashcam videos or photos, real license plates, personal coordinates, SQLite databases (`.data/`), signing keys, or `ADMIN_TOKEN`.
- **Keep private adapters separate**: Proprietary third-party submission adapters and the Cloudflare market backend live in the private companion repository and are distributed only as Ed25519-signed controlled packages via `plugins.xxstudio.xyz`.
- **Keep host code generic**: Do not hardcode city-specific upload rules or undocumented third-party endpoints in the core repository.
