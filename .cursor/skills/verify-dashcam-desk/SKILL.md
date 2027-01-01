---
name: verify-dashcam-desk
description: "Verify Dashcam Desk end to end using an isolated 0700 temp workspace (/tmp/dashcam-desk-qa-$RUN_ID) and redacted evidence directory (/tmp/dashcam-desk-qa-evidence/$RUN_ID). Exercises architecture boundary guardrails and built-in plugin 1:1 sync (including negative fail-closed fixtures), fast-check domain property invariants plus full TS/Go unit regression, isolated local build and full HTTP/Range/migration/export/plugin E2E, and MyGo native source authentication plus repository privacy redlines. Use when validating Dashcam Desk invariants without touching real dashcam footage, 视频交付/, .data/, AuthKey_*.p8, signing, or releases."
---

# Verify Dashcam Desk

本 Skill 面向冷启动验证代理：使用完全隔离的临时工作目录（`/tmp/dashcam-desk-qa-$RUN_ID/`，权限 `0700`）与独立脱敏证据目录（`/tmp/dashcam-desk-qa-evidence/$RUN_ID/`，权限 `0700`），端到端验证 Dashcam Desk 的静态架构边界与内置插件 1:1 同步、核心领域 `fast-check` 属性不变量与 TS/Go 全量回归、隔离副本本地构建与全量 E2E 主链路，以及桌面原生播放器源码鉴权与仓库隐私红线。

> **安全边界**：本流程仅使用动态合成媒体与合成数据，严禁读取/修改/移动/删除/暂存 `视频交付/`、`.data/`、`AuthKey_*.p8`、`dist/`、`tmp/`；严禁向原仓库目录写入任何临时测试产物或构建输出；严禁触碰真实行车记录仪视频、真实车牌、真实个人 GPS 坐标或外部提交平台；严禁触发发版流程或按进程名杀进程（`pkill`/`killall`）。

## Launch

本 Harness 为短生命周期演练编排器：`init` 会创建 `0700` 隔离工作区（含 `data/`、`workspace/`、`boundary-fixtures/`、`home/`、`tmp/`）与独立脱敏证据目录（含 `transcripts/`），生成随机合成脱敏令牌 `qa_token`（`qa_state.json` 权限 `0600`），并通过只读 `lstatSync` 记录原仓库受保护项（`视频交付`、`.data`、`AuthKey_*.p8`）的元数据快照（绝不读取内部内容）及 `git status --porcelain` 基线。

```bash
export PATH="${HOME}/.local/share/fnm/aliases/default/bin:${HOME}/.npm-global/bin:/opt/homebrew/bin:/usr/local/bin:${PATH}"
export RUN_ID="qa-$(date +%Y%m%d-%H%M%S)"
HARNESS=".cursor/skills/verify-dashcam-desk/scripts/qa_harness.sh"
RUN_ID="$RUN_ID" "$HARNESS" init
```

就绪标志：`init` 以退出码 `0` 结束，打印：
- `已初始化隔离 QA 实例: WORK_ROOT=/tmp/dashcam-desk-qa-$RUN_ID`
- `证据留存目录: EVIDENCE_DIR=/tmp/dashcam-desk-qa-evidence/$RUN_ID`

不同 `RUN_ID` 拥有互不重叠的 `WORK_ROOT` 与 `EVIDENCE_DIR`，可并发运行互不干扰。

## Doctor

驱动任何演练前先执行只读健康体检：

```bash
RUN_ID="$RUN_ID" "$HARNESS" doctor
```

必须看到 `"ok": true`，且以下必选项均为 `true`：
- `node_ge_22`、`pnpm_available`、`go_available`
- `ffmpeg_available`、`ffprobe_available`、`videotoolbox_available`
- `oxlint_available`、`fast_check_available`
- `core_entries_present`（`package.json`、`scripts/check-boundaries.mjs`、`scripts/build-local.mjs`、`scripts/test-local.mjs`、`scripts/test-mygo-native-source.mjs`、`tests/properties.test.ts`）
- `work_dir_mode_0700`、`data_dir_mode_0700`、`work_dir_outside_repo`
- `evidence_outside_work_root`、`evidence_dir_writable`

## Drive

先阅读特征地图索引 [features/README.md](./features/README.md)，再按对应特征文件逐项驱动：

- [architecture-boundaries-and-plugin-sync.md](./features/architecture-boundaries-and-plugin-sync.md)：正向执行 `oxlint` 与 `scripts/check-boundaries.mjs`，并在 `/tmp/dashcam-desk-qa-$RUN_ID/boundary-fixtures/` 中合成 4 类违规夹具验证护栏 fail-closed 拦截（`drive-boundaries`）。
- [domain-properties-and-unit-regression.md](./features/domain-properties-and-unit-regression.md)：执行无副作用类型检查（`tsc --noEmit --incremental false`）、`fast-check` 属性不变量压测、全量 TS 单测、`desktop/mygo` Go 单测，并附带 `qa_token` 金丝雀校验日志脱敏链路（`drive-domain`）。
- [isolated-local-build-and-e2e.md](./features/isolated-local-build-and-e2e.md)：在 `/tmp/dashcam-desk-qa-$RUN_ID/workspace/` 白名单受控副本中运行 `build-local.mjs` 与 `test-local.mjs`（合成视频扫描、Range 流、迁移并发保存、多车追加、后台导出中断恢复、多段 SHA-256 校验、线下流转、插件信号链）（`drive-local-e2e`）。
- [desktop-native-source-and-privacy-redlines.md](./features/desktop-native-source-and-privacy-redlines.md)：在隔离工作区执行 `test-mygo-native-source.mjs`（桌面会话/原生播放器 token/头伪造/符号链接与文件篡改 fail-closed），并只读核验仓库 `git ls-files` 隐私与 macOS 签名红线（`drive-native-privacy`）。

一键跑完四大特征域演练：

```bash
RUN_ID="$RUN_ID" "$HARNESS" drive-all
```

也可单独重跑某一特征域：

```bash
RUN_ID="$RUN_ID" "$HARNESS" drive-boundaries
RUN_ID="$RUN_ID" "$HARNESS" drive-domain
RUN_ID="$RUN_ID" "$HARNESS" drive-local-e2e
RUN_ID="$RUN_ID" "$HARNESS" drive-native-privacy
```

## Evidence

- 所有脱敏证据均写入独立目录 `/tmp/dashcam-desk-qa-evidence/$RUN_ID/`：
  - `transcripts/*.stdout.txt`、`*.stderr.txt`、`*.meta.json`（自动脱敏 `qa_token`、`$HOME`、URL token/api_key 与常见密钥前缀）
  - `audit_report.json`（驱动退出码、零敏感泄露、零媒体/证书/数据库残留、受保护项完好与仓库洁净度审计结果）
- 执行审计扫描确认 `"ok": true`、`"leak_hits": {}`、`"protected_untouched": true` 且 `"repo_clean_of_qa_artifacts": true`：

```bash
RUN_ID="$RUN_ID" "$HARNESS" audit
```

## Cleanup

无论演练成功或失败，结束后都必须执行清理。清理会按记录的 PID（如有）精确终止遗留进程并销毁 `/tmp/dashcam-desk-qa-$RUN_ID`，**绝不删除**脱敏证据目录 `/tmp/dashcam-desk-qa-evidence/$RUN_ID`：

```bash
RUN_ID="$RUN_ID" "$HARNESS" cleanup
```

清理后必须确认：
1. `/tmp/dashcam-desk-qa-$RUN_ID` 已不存在；
2. `/tmp/dashcam-desk-qa-evidence/$RUN_ID/audit_report.json` 与 `transcripts/` 依然完好存在；
3. 原仓库 `git status --short --branch` 未出现任何 QA 泄漏产物，原有 `视频交付/` 完好未动。

## Helpers

- [scripts/qa_harness.sh](./scripts/qa_harness.sh)（可执行脚本）：
  - `RUN_ID=<id> qa_harness.sh init`：创建 `0700` 隔离工作区、脱敏证据目录、合成令牌与受保护项元数据基线。
  - `RUN_ID=<id> qa_harness.sh doctor`：只读环境与隔离红线体检。
  - `RUN_ID=<id> qa_harness.sh drive-boundaries`：正向 `oxlint` / 边界检查与 4 类负向违规夹具 fail-closed 演练。
  - `RUN_ID=<id> qa_harness.sh drive-domain`：无副作用 `tsc`、`fast-check` 属性压测、全量 TS/Go 单测与脱敏金丝雀校验。
  - `RUN_ID=<id> qa_harness.sh drive-local-e2e`：在隔离副本中执行 `build-local.mjs` 与 `test-local.mjs` 全量 E2E。
  - `RUN_ID=<id> qa_harness.sh drive-native-privacy`：在隔离副本中执行 `test-mygo-native-source.mjs` 与仓库隐私/签名红线核验。
  - `RUN_ID=<id> qa_harness.sh drive-all`：串行执行全部四大特征域演练。
  - `RUN_ID=<id> qa_harness.sh audit`：核验所有驱动退出码为 `0`、零泄露、零媒体残留且原仓库与受保护项未受损。
  - `RUN_ID=<id> qa_harness.sh cleanup`：停止记录的残留进程、销毁临时工作区并列示留存证据。
