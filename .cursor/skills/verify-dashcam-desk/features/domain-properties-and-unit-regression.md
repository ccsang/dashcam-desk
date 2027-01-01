# Domain properties and unit regression

通过 `fast-check` 属性不变量、无副作用 TypeScript 类型检查、全量 TS 单元测试与 `desktop/mygo` Go 单元测试，证明核心领域行为在大量随机边界输入下保持守恒、幂等与 fail-closed。

## Sub-features

- `no-emit-no-incremental-typecheck`：执行 `tsc --noEmit --incremental false`，在不改写仓库 `tsconfig.tsbuildinfo` 的前提下核验全仓严格类型安全。
- `fast-check-property-invariants`：执行 `node --test --experimental-strip-types tests/properties.test.ts`，覆盖时间轴/导出区间守恒、GPS/坐标转换往返与球面不等式、车牌/日期/插件包路径规范化与脱敏、插件契约与生命周期/提交锁幂等与 fail-closed。
- `ts-and-go-unit-regression`：运行 `pnpm test` 与 `cd desktop/mygo && go test -count=1 ./...`（设置隔离 `GOCACHE` 或沿用 Go 缓存但不写入仓库目录）。
- `redaction-canary`：在输出末尾回显本次 `qa_token` 金丝雀值，供 `audit` 反证 `redact_stream` 确实将其脱敏为 `[REDACTED_QA_TOKEN]` 且零明文残留。

## How to get to it (user POV)

- 开发者修改 `lib/`、`plugins/builtin/` 或 `desktop/mygo/` 后运行 `pnpm typecheck && pnpm run test:properties && pnpm test && pnpm run test:go` 验证核心语义不退化。

## Driving it with qa_harness.sh

Preconditions:

- 已执行 `init` 与 `doctor`（`"ok": true`）。

- 运行 `RUN_ID="$RUN_ID" "$HARNESS" drive-domain`。
- 预期退出码 `0`，脱敏 stdout 包含 `"ok": true` 且 `typecheck_ok`、`properties_ok`、`ts_tests_ok`、`go_tests_ok` 均为 `true`，同时 `redaction_canary` 字段值为 `[REDACTED_QA_TOKEN]`。

## Gotchas

- `pnpm typecheck` 默认启用 `tsconfig.json` 中的 `incremental: true` 会改写仓库根目录的 `tsconfig.tsbuildinfo`；本隔离驱动显式传入 `--incremental false` 以确保仓库工作区绝对洁净。
- `tests/properties.test.ts` 通过 `node --test --experimental-strip-types` 直接运行，不依赖额外编译产物或打包器。
