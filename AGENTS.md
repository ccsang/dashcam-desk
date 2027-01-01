# Dashcam Desk

## Architecture & Boundaries

- `app/`, `components/`, `hooks/`: React 19 客户端视图层；仅通过 `/api/local/*` 与 `types/evidence-desktop.d.ts` 通信，严禁值导入 `node:*`、`lib/storage/*` 或服务端专属模块。
- `lib/`: 纯领域内核（时间轴对齐、OCR 识别、导出、存储与 `lib/plugins/contracts.ts` 契约）；严禁反向依赖 `components/`、`local/` 或 `desktop/`。
- `plugins/builtin/`: 7 类扩展点的内置插件实现（须与 `scripts/builtin-plugin-files.mjs` 1:1 哈希同步）；开源宿主保持通用，严禁在宿主硬编码城市专属接口或私有提交逻辑。
- `local/`, `vite/`: 本地 Node HTTP 服务与 Vite 媒体插件，负责编排 `lib/` 与 `plugins/`，不得夹带前端视图状态。
- `desktop/mygo/`, `desktop/shared/`, `scripts/*.{m,swift}`: Go + WKWebView 桌面壳层、更新器与原生助手；严禁绕过会话/原生 token 暴露未索引宿主路径或访问私有 TCC API。

## Verification Strategy (Lean / Fast / Robust)

- **行为优先测试原则**（对齐 `principle-test-behavior-not-implementation`）：只测外部可观测行为与公开契约（`/api/local/*` HTTP/Range/乐观锁与状态机契约、`lib/` 纯函数与 `lib/plugins/contracts.ts` 扩展点契约、`desktop/mygo/` 会话/原生 token 与指纹绑定契约）；优先 `fast-check` 属性不变量与端到端本地主链路（`pnpm test:local`、`node scripts/test-mygo-native-source.mjs`），避免耦合私有内部实现细节编写脆弱白盒单测。
- **生产运行时零额外校验依赖**：`oxlint`、`fast-check` 等校验工具仅置于 `devDependencies`，绝不引入生产运行时依赖。

## Verification Commands

- 一键全量验证门禁：`pnpm run verify`（串联 `typecheck` → `lint` → `lint:boundaries` → `test` → `test:go` → `build:local` → `test:local` → `node scripts/test-mygo-native-source.mjs`）
- 静态类型、规范与架构边界护栏：`pnpm typecheck && pnpm lint && pnpm run lint:boundaries`
- 核心领域属性测试（`fast-check`）：`pnpm run test:properties`
- 全量单元测试（TS + Go）：`pnpm test && pnpm run test:go`
- 本地构建与全量 E2E（必跑）：`pnpm build:local && pnpm test:local && node scripts/test-mygo-native-source.mjs`
- 桌面 WKWebView 独立沙盒冒烟：`sh desktop/mygo/run.sh -smoke -test-root "$(mktemp -d)"`
- 项目级隔离 QA Skill 演练（详见 [.cursor/skills/verify-dashcam-desk/SKILL.md](.cursor/skills/verify-dashcam-desk/SKILL.md)；临时工作区位于 `0700` `/tmp/dashcam-desk-qa-$RUN_ID/`，脱敏证据留存路径为 `/tmp/dashcam-desk-qa-evidence/$RUN_ID/`）：
  ```bash
  RUN_ID="qa-$(date +%Y%m%d-%H%M%S)" && HARNESS=".cursor/skills/verify-dashcam-desk/scripts/qa_harness.sh" && RUN_ID="$RUN_ID" "$HARNESS" init && RUN_ID="$RUN_ID" "$HARNESS" doctor && RUN_ID="$RUN_ID" "$HARNESS" drive-all && RUN_ID="$RUN_ID" "$HARNESS" audit && RUN_ID="$RUN_ID" "$HARNESS" cleanup
  ```
- Web UI 截图巡检：启动 `pnpm start`（或 `pnpm dev`），运行 `ego-browser skill` 后通过 `ego-browser nodejs -e '...'` 采集双视口 `snapshot()` 与 `screenshot()`。

## Tool & Media Routing

- **默认浏览器**：网页操作、UI 验收与截图默认使用 `ego-browser`（首次调用前必跑 `ego-browser skill`），不混用 Playwright 或内置无状态浏览器。
- **视频剪辑导出**：本地视频剪辑、变速、字幕混音与导出优先走 `gocut` CLI 原生硬件加速管线。
- **FFmpeg 硬编强制**：调用 `ffmpeg` 时在 macOS 强制走 `h264_videotoolbox` / `hevc_videotoolbox`（配合 `-hwaccel videotoolbox` / `scale_vt`），严禁多图 `-loop 1` + `alphamerge` + 全核 `libx264` 暴力软编。
- **3D / Blender 资产**：Blender 场景巡检与处理走 `magpie` 的 `blender-lab__*` 工具与 Metal GPU 硬加速渲染。

## Non-Negotiable Rules

- **源素材严格只读**：用户行车记录仪源媒体只读，严禁原地修改、改权限或在非 APFS/非 CoW 卷上硬链接污染源文件。
- **隐私与密钥红线**：严禁提交真实车牌、个人 GPS 坐标、实拍素材（如 `视频交付/`、`.data/`）或 `*.p8`/`*.p12`/`*.pfx`/API Key 凭证；安全问题须私密上报。
- **分发签名公证**：正式分发包必须完成 Developer ID 签名与 Apple Notarization 公证，严禁使用 `--deep --sign -` 绕过签名校验。
- **直推与发版闭环**：单测与全量 E2E 验证无误提交后直接 `git push`；功能或性能改动就绪后激活 `release-ship` 技能完成自动发版与 CI 验收。
