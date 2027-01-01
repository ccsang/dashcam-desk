# Desktop native source and privacy redlines

在隔离副本中验证 MyGo 原生播放器数据源鉴权端点（会话隔离、原生 token、浏览器 Origin/Sec-Fetch 欺骗拦截、符号链接目录与文件篡改 fail-closed），同时只读核验原仓库已跟踪文件未违背隐私、密钥与 macOS 签名红线。

## Sub-features

- `mygo-native-source-contract`：在隔离副本中运行 `node scripts/test-mygo-native-source.mjs`（若未先执行 `drive-local-e2e`，自动准备隔离副本并构建 `dist/local`），确认所有鉴权拒绝路径与指标准确返回预期状态码（`200`/`206`/`400`/`403`/`404`/`409`）。
- `tracked-privacy-and-signing-audit`：通过 `git ls-files` 只读核验无 `.data/`、数据库、真实媒体或证书私钥被跟踪，且 `desktop/`、`scripts/`、`lib/` 中不含 `codesign --deep --sign -` 或私有 TCC API（`TCC.db`、`kTCCService*`、`TCCAccessPreflight`）。

## How to get to it (user POV)

- 开发者涉及桌面壳层、本地 HTTP 服务鉴权或原生播放器桥接改动后，执行 `pnpm build:local && node scripts/test-mygo-native-source.mjs` 验证未索引宿主路径永不暴露。

## Driving it with qa_harness.sh

Preconditions:

- 已执行 `init` 与 `doctor`（`"ok": true`）。

- 运行 `RUN_ID="$RUN_ID" "$HARNESS" drive-native-privacy`。
- 预期退出码 `0`，脱敏 stdout 包含 `PASS MyGo native source authentication and fingerprint-bound byte ranges` 以及最终 JSON `"ok": true`、`native_source_ok: true`、`tracked_privacy_ok: true`、`signing_and_tcc_ok: true`。

## Gotchas

- `scripts/test-mygo-native-source.mjs` 会导入 `desktop/shared/test-network.mjs` 拦截非回环网络请求，因此隔离副本中必须包含完整的 `desktop/` 目录。
- 本特征不运行 `pnpm desktop:package`、签名或公证，也不触碰 `release.yml` 或真实硬件设备目录。
