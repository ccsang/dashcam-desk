# Isolated local build and E2E

在物理隔离的临时白名单副本中构建 `dist/local/*` 并端到端运行 `scripts/test-local.mjs`，证明导入扫描、HTTP Range 流式播放、迁移期并发草稿保存、多车追加、后台导出中断恢复、多段 SHA-256 校验、线下流转与插件信号链全部真实跑通且零污染原仓库。

## Sub-features

- `allowlisted-workspace-clone`：将白名单源码目录与根配置复制到 `/tmp/dashcam-desk-qa-$RUN_ID/workspace/`，软链 `node_modules`，物理排除 `视频交付/`、`.data/`、`AuthKey_*.p8`、`dist/`、`tmp/`、`.git/`。
- `isolated-local-build`：在隔离副本中执行 `node scripts/build-local.mjs`，生成 `dist/local/client`、`server.mjs`、`recover.mjs` 与 `recipe-worker.mjs`，绝不覆盖原仓库 `dist/`。
- `full-local-e2e-suite`：在隔离 `HOME` 与 `TMPDIR` 下运行 `node scripts/test-local.mjs`，以 `ffmpeg` 动态合成极小测试视频验证核心端到端主链路与故障恢复。

## How to get to it (user POV)

- 开发者或发布前 CI 执行 `pnpm build:local && pnpm test:local`，确认前端打包资源与本地服务接口在干净数据库中完整可用。

## Driving it with qa_harness.sh

Preconditions:

- 已执行 `init` 与 `doctor`（`"ok": true`）。

- 运行 `RUN_ID="$RUN_ID" "$HARNESS" drive-local-e2e`。
- 预期退出码 `0`，脱敏 stdout 包含 `PASS telemetry`、`PASS review rollout`、`PASS built local UI/assets` 以及最终 JSON `"ok": true`、`isolated_workspace_used: true`、`build_local_ok: true`、`test_local_ok: true`。

## Gotchas

- `scripts/build-local.mjs` 会通过 `scripts/builtin-plugin-files.mjs` 读取内置插件源文件计算 `__MYGO_BUILTIN_HASHES__`，因此白名单副本必须完整包含 `plugins/`、`lib/`、`scripts/` 与 `local/`、`app/`、`components/`、`hooks/`、`types/`、`config/`、`models/`、`public/`、`vite/`、`desktop/`、`tests/`。
- `scripts/test-local.mjs` 会在临时目录生成 9 MiB 填充片段以测试大文件多段拷贝加速与 SHA-256 缓存，并在 `finally` 中自行清理；整个临时目录已重定向至 `/tmp/dashcam-desk-qa-$RUN_ID/tmp/`。
