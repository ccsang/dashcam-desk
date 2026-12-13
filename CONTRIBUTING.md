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

---

## 6. Automated Releases & GitHub Secrets

[`.github/workflows/release.yml`](.github/workflows/release.yml) builds macOS (`darwin-arm64` + `darwin-amd64`) and Windows (`windows-amd64` portable `.zip` + NSIS `.exe` installer) desktop packages, verifies targets, generates `SHA256SUMS` and SLSA build provenance, creates a draft GitHub Release before publishing, and sends a Discord notification when configured.

### Triggering a Release

- **Dry-run without publishing**: Run the **Release** workflow manually from GitHub Actions (`workflow_dispatch`) with `publish = false` (the default) to build and inspect artifacts safely.
- **Official release**: Push a version tag matching `v*`:
  ```sh
  git tag v0.2.0
  git push origin v0.2.0
  ```

### Repository Secrets (GitHub Actions)

Configure these under **Settings → Secrets and variables → Actions**:

| Secret | Purpose | Required |
| --- | --- | --- |
| `MAC_CERTIFICATE_P12` | Base64-encoded `.p12` export of your `Developer ID Application` certificate | Optional (falls back to ad-hoc signing if omitted) |
| `MAC_CERTIFICATE_PASSWORD` | Password protecting the `.p12` archive | Required when `MAC_CERTIFICATE_P12` is set |
| `APPLE_API_KEY_P8` | App Store Connect API `.p8` private key (raw PEM or base64) for `notarytool` | Recommended for notarization |
| `APPLE_API_KEY_ID` | App Store Connect API Key ID | Required with `APPLE_API_KEY_P8` |
| `APPLE_API_ISSUER` | App Store Connect Issuer UUID | Required with `APPLE_API_KEY_P8` |
| `APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID` | Alternative Apple ID notarization fallback if App Store Connect API Key is not used | Optional fallback |
| `DISCORD_RELEASE_WEBHOOK_URL` | Discord channel webhook URL for release announcements | Optional (skipped if omitted) |
