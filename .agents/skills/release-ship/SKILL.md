---
name: release-ship
description: >-
  Dashcam Desk 端到端发版工作流。当功能开发、性能优化或缺陷修复验证完成需要发布新版本，
  或用户要求打包发版、打 tag、推送 GitHub Release 时激活本技能。涵盖全量单测与 E2E 门禁、
  自动递增版本号、编写详尽 Release Log、核验直观安装包命名与自动更新兼容产物、推送 tag 及跟踪确认 CI 绿灯。
---

# Dashcam Desk Release & Ship Workflow

在功能/性能优化或重要修复完成后，按以下 6 个步骤一次性闭环发布流程，无需中途停顿等待额外催促。

## Step 1: 工作区安全审计与全量 E2E 门禁

1. 检查 `git status -s` 与 `git diff`：确认工作区无意外遗留改动，**严禁暂存**任何私钥证书（`*.p8`、`*.p12`、`*.pfx`）、`.data/`、真实车牌坐标或本地交付素材（如 `视频交付/`）。
2. 若本次改动跨度较大或涉及并发/存储迁移/安全边界，先对变更做独立只读审查确认无回归隐患。
3. 依次跑通全量静态检查、Node 与 Go 单元测试、本地生产构建及 **端到端（E2E）集成测试**（任一失败必须先修复重跑，严禁带病发版）：
   ```sh
   pnpm typecheck && pnpm lint
   pnpm test && (cd desktop/mygo && go test -count=1 ./...)
   pnpm build:local && pnpm test:local && node scripts/test-mygo-native-source.mjs
   ```
   （若本次涉及桌面壳层或 UI 视图变更，须额外确保 `sh desktop/mygo/run.sh -smoke -test-root "$(mktemp -d)"` 通过。）

## Step 2: 核验双轨安装包命名契约

检查 `.github/workflows/release.yml`（尤其在修改过打包脚本或 CI 时），确保同时产出以下两类资产：

1. **面向用户手动下载的直观命名安装包**（严禁对用户暴露难区分的裸 `arm64` / `amd64`）：
   - `dashcam-desk-v<VERSION>-macOS-Apple-Silicon.dmg`（及 `.zip`）
   - `dashcam-desk-v<VERSION>-macOS-Intel.dmg`（及 `.zip`）
   - `dashcam-desk-v<VERSION>-Windows-x64-Setup.exe` 与 `dashcam-desk-v<VERSION>-Windows-x64-Portable.zip`
2. **面向内置自动更新器的兼容目标产物**（保证存量客户端平滑自动更新，严禁改名或删减）：
   - `dashcam-desk-v<VERSION>-darwin-arm64.tar.gz` + `update-darwin-arm64.json`
   - `dashcam-desk-v<VERSION>-darwin-amd64.tar.gz` + `update-darwin-amd64.json`
   - `dashcam-desk-v<VERSION>-windows-amd64.tar.gz` + `update-windows-amd64.json`
   - `SHA256SUMS` 完整性校验清单

## Step 3: 自动 Bump Version 并提交

1. 查询当前最新 tag 与 `package.json` 版本号：
   ```sh
   git fetch --tags origin
   git tag -l 'v*' --sort=-v:refname | head -n 5
   ```
2. 按 SemVer 自动递增 `package.json` 中的 `"version"`（常规迭代/修复/性能提升递增 patch，如 `0.2.28` -> `0.2.29`；破坏性或大特性里程碑按需递增 minor），确认 `v<VERSION>` 尚未存在。
3. 提交代码与版本号变更至 `main`（提交信息遵循 Conventional Commits，末尾可标注 `(v<VERSION>)`）。

## Step 4: 编写详尽可读的 Release Log（写入 Annotated Tag）

`.github/workflows/release.yml` 会提取 annotated tag 的完整正文（或 `docs/releases/v<VERSION>.md`）作为 GitHub Release 核心说明并同步注入自动更新器 `update-*.json`（下方由 CI 自动追加下载指引表）。

- **红线**：严禁留空、严禁只写单行 `Release v<VERSION>` 占位符、严禁仅放一条 GitHub Compare 链接！
- **写作标准**：对比上一版本 tag 到 `HEAD` 的全部改动（`git log <PREV_TAG>..HEAD`），以 `# Dashcam Desk v<VERSION>` 开头，按实际变更类别（如 `## 新功能`、`## 体验优化与修复`、`## 性能优化`、`## 稳定性与安全加固`）分节详述：
  - 清晰说明**问题背景/根因**（若是修复/优化）、**核心实现与交互变化**、**用户可感知收益**及**回归测试覆盖**。
- 使用临时文件创建 annotated tag 并当场复核正文：
  ```sh
  NOTES_FILE="$(mktemp)"
  cat <<'EOF' > "$NOTES_FILE"
  # Dashcam Desk v<VERSION>

  ## <分类标题>
  ### <变更小标题>
  - ...
  EOF
  git tag -a "v<VERSION>" -F "$NOTES_FILE"
  rm -f "$NOTES_FILE"
  git show --no-patch "v<VERSION>"
  ```

## Step 5: 推送 Main 与 Tag 触发构建

```sh
git push origin main "v<VERSION>"
```

## Step 6: 跟踪确认 GitHub Release CI 绿灯与产物完整性

1. 定位刚触发的 `Release`（及 `CI`）工作流运行记录并持续等待直至完结（macOS 签名与 Apple `notarytool` 公证通常需数分钟至十余分钟，禁止未等完结即宣告成功）：
   ```sh
   gh run list --workflow=release.yml --limit 3
   gh run watch <RELEASE_RUN_ID> --exit-status
   ```
2. 若任一平台 Job 失败，立即执行 `gh run view <RELEASE_RUN_ID> --log-failed` 排查根因，修复后重新推进版本闭环。
3. CI 全绿后，核验最终已发布的 GitHub Release 状态：
   ```sh
   gh release view "v<VERSION>" --json tagName,isDraft,prerelease,url,assets,body
   ```
   确认 `isDraft` 为 `false`、`body` 包含详尽 Release Log 与下载指引表，且 Step 2 中的全平台直观安装包与自动更新兼容包全部上传到位，最后向用户汇报 Release 链接与资产核验结果。
