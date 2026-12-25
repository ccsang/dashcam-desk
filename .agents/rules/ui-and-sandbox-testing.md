---
trigger: glob
description: 前端 React/CSS 视图及桌面原生壳层（Go WKWebView / AppKit / Swift / ObjC）变更时的双视口截图验收与独立沙盒隔离测试规范
globs: "**/app/**/*.tsx, **/app/**/*.css, **/components/**/*.tsx, **/components/**/*.css, **/hooks/**/*.ts, **/local/index.html, **/local/main.tsx, **/desktop/mygo/**/*.go, **/desktop/mygo/**/*.m, **/desktop/mygo/**/*.h, **/desktop/mygo/preload.js, **/scripts/*.swift, **/scripts/*.m"
---

# UI 双视口验收与独立模拟器/桌面沙盒测试规范

## 1. Web / React 视图双视口巡检（`ego-browser`）

修改 `app/`、`components/`、`hooks/` 或样式文件后，除通过 `pnpm typecheck` 外，必须在真实运行态完成双视口视觉与交互核验：

1. 先执行 `pnpm build:local && pnpm start`（或开发态 `pnpm dev`）启动本地服务，并运行 `ego-browser skill` 加载最新 API。
2. 通过 `ego-browser nodejs -e '...'` 创建独立 `TaskSpace`，依次在以下**双视口**下检查目标页面与弹窗/抽屉状态：
   - **桌面标准工作台视口**：`1440 × 900`（核验多栏面板、时间轴、信号链连线与表格对齐）。
   - **紧凑窗口 / 窄视口断点**：`1024 × 720`（若涉及响应式折叠或 `use-mobile.ts` `< 768px` 分支，额外覆盖 `390 × 844`）。
3. 视口切换使用 `await page.cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: false })`，随后采集 `page.snapshot()` 与 `page.screenshot()` 并用 `read_file` 检视截图：
   - 确认无文本裁切、横向溢出、悬浮层遮挡、4px 间距体系错位或暗色/亮色对比度失真；
   - 确认键盘 `:focus-visible` 焦点环清晰、`prefers-reduced-motion` 下无强制闪烁动画。
4. 验收结束后必须在新一轮调用 `await task.finish({ keep: [] })` 回收标签页，严禁关闭标记为 `(user)` 的用户自有页面。

## 2. 桌面壳层 / Swift & AppKit 原生视图独立沙盒测试

修改 `desktop/mygo/`（WKWebView 容器、AppKit 原生播放器、回环代理守卫）或 Swift/Objective-C 视图与扩展时：

- **严禁污染用户生产数据目录**：禁止直接挂载默认生产 Profile 跑破坏性冒烟测试；必须分配全新临时目录作为隔离沙盒：
  - Go 桌面单测与回环锁定测试：`cd desktop/mygo && go test -count=1 ./...`
  - WKWebView 真实窗口独立沙盒冒烟：`sh desktop/mygo/run.sh -smoke -test-root "$(mktemp -d)"`
  - 原生播放器鉴权与指纹边界回归：`node scripts/test-mygo-native-source.mjs`
- **模拟器沙盒隔离（若涉及 Xcode / Swift Simulator 宿主）**：必须指定独立 Simulator UDID 或独立数据容器启动、截图留证并在测试后清理临时容器，不得复用或篡改宿主默认模拟器状态。
