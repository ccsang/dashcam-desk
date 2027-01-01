# Architecture boundaries and plugin sync

确保 Dashcam Desk 严格遵守 React 客户端层、领域内核 `lib/`、内置插件哈希清单 `scripts/builtin-plugin-files.mjs` 以及已跟踪文件密钥卫生四条静态边界护栏，并在任何违规出现时立即 fail-closed 阻断。

## Sub-features

- `oxlint-and-boundaries-positive`：对仓库执行 `pnpm lint` 与 `node scripts/check-boundaries.mjs`，确认现有客户端、领域层、内置插件与已跟踪文件全部绿灯。
- `client-value-import-guard`：在隔离夹具中向 `components/` 写入值导入 `node:fs` 或 `@/lib/storage/media-index.ts`，确认护栏返回非零并命中 `[client-boundary]`（同时验证 `import type` 允许通过）。
- `lib-reverse-import-guard`：在隔离夹具中向 `lib/` 写入反向导入 `components/` 或 `local/`，确认护栏返回非零并命中 `[lib-reverse-import]`。
- `builtin-plugin-sync-guard`：在隔离夹具中向 `plugins/builtin/` 新增未登记子目录，确认护栏返回非零并命中 `[builtin-plugin-sync]`。
- `secret-hygiene-guard`：在隔离夹具中放入合成 `.p8` 文件及私钥头文本，确认护栏返回非零并命中 `[secret-hygiene]`。

## How to get to it (user POV)

- 开发者或 CI 在合入 PR 前运行 `pnpm lint && pnpm run lint:boundaries`（或一键 `pnpm run verify`），数秒内获得架构边界与插件清单同步状态。

## Driving it with qa_harness.sh

Preconditions:

- 已执行 `init` 与 `doctor`（`"ok": true`）。

- 运行 `RUN_ID="$RUN_ID" "$HARNESS" drive-boundaries`。
- 预期退出码 `0`，`/tmp/dashcam-desk-qa-evidence/$RUN_ID/transcripts/drive-boundaries.stdout.txt` 中包含 `"ok": true`，且 `repo_lint_ok`、`repo_boundaries_ok`、`rejected_client_value_import`、`allowed_client_type_import`、`rejected_lib_reverse_import`、`rejected_builtin_plugin_drift`、`rejected_secret_hygiene` 均为 `true`。

## Gotchas

- `scripts/check-boundaries.mjs` 在检测 Git 仓库时仅通过 `git ls-files` 获取已跟踪文件清单，绝不读取被 `.gitignore` 忽略的 `AuthKey_*.p8`、`.data/`、`dist/` 或未跟踪的 `视频交付/`。
- `oxlint` 启用了 `typeAware` 与 `typeCheck`，在无 `node_modules` 或 `.oxlintrc.json` 不匹配时会失败，因此 `doctor` 会预先检查 `oxlint_available`。
