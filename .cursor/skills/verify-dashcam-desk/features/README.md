# Dashcam Desk verification map

本目录是 Dashcam Desk 隔离验证体系的持续维护特征地图。执行演练前请先阅读本索引，再按具体 feature 文件核对前置条件、驱动步骤与预期产物。

## Baseline preconditions

- 使用独立 `RUN_ID` 执行 `.cursor/skills/verify-dashcam-desk/scripts/qa_harness.sh init`，创建 `0700` `/tmp/dashcam-desk-qa-$RUN_ID/` 与独立脱敏证据目录 `/tmp/dashcam-desk-qa-evidence/$RUN_ID/`。
- 执行 `RUN_ID=$RUN_ID .cursor/skills/verify-dashcam-desk/scripts/qa_harness.sh doctor`，要求输出 `"ok": true`。
- 严禁读取、修改、移动、删除或暂存 `视频交付/`、`.data/`、`AuthKey_*.p8`、`dist/`、`tmp/`；严禁向原仓库写入任何 QA 临时产物或构建输出。

## Driving conventions

- 脚本顶部自动注入 `fnm`、`pnpm`、`go`、`ffmpeg`、`ffprobe` 所在 PATH，兼容非交互式 shell。
- 所有落盘到证据目录的 stdout/stderr/meta 自动通过脱敏过滤器，将合成 `qa_token` 替换为 `[REDACTED_QA_TOKEN]`、`$HOME` 替换为 `[REDACTED_HOME]`，并抹除 URL token/api_key 与常见密钥字面量。
- `drive-local-e2e` 与 `drive-native-privacy` 在 `/tmp/dashcam-desk-qa-$RUN_ID/workspace/` 白名单受控副本中运行（软链 `node_modules`，物理排除 `视频交付/`、`.data/`、`AuthKey_*.p8`、`dist/`、`tmp/`、`.git/`），并将 `HOME` 与 `TMPDIR` 指向隔离目录。
- `cleanup` 只销毁 `/tmp/dashcam-desk-qa-$RUN_ID/`，绝不删除 `/tmp/dashcam-desk-qa-evidence/$RUN_ID/`。

## Proof and skip reporting

- 每项驱动均留存脱敏 `stdout.txt`、`stderr.txt` 与记录退出码的 `.meta.json`。
- 审计 `audit` 不仅核对退出码全为 `0`，还校验 `leak_hits` 为空、证据目录无 `.mp4`/`.mov`/`.sqlite`/`.p8`/`.p12`/`.pfx` 残留、受保护项 `lstat` 快照未变化、且原仓库未产生新增未跟踪或污染文件。
- 桌面 WKWebView GUI 冒烟与真实浏览器双视口截图巡检不属于默认无头 Harness 范围，需要时另行使用 `sh desktop/mygo/run.sh -smoke -test-root "$(mktemp -d)"` 与 `ego-browser`。

## Feature entry contract

每个 feature 文件以一个 H1 标题与一段用户视角摘要开头，随后固定包含且仅包含以下四个 H2 标题（按序）：

1. `Sub-features`
2. `How to get to it (user POV)`
3. `Driving it with qa_harness.sh`
4. `Gotchas`

## Features

- [Architecture boundaries and plugin sync](./architecture-boundaries-and-plugin-sync.md)：覆盖正向 `oxlint` / `check-boundaries.mjs` 与 4 类隔离负向夹具的 fail-closed 拦截。
- [Domain properties and unit regression](./domain-properties-and-unit-regression.md)：覆盖无副作用 `tsc`、`fast-check` 属性不变量、全量 TS/Go 单测与日志脱敏金丝雀验证。
- [Isolated local build and E2E](./isolated-local-build-and-e2e.md)：覆盖隔离白名单副本中的 `build-local.mjs` 与 `test-local.mjs` 全量主链路 E2E。
- [Desktop native source and privacy redlines](./desktop-native-source-and-privacy-redlines.md)：覆盖隔离副本中的 `test-mygo-native-source.mjs` 与仓库已跟踪文件隐私/签名红线核验。
