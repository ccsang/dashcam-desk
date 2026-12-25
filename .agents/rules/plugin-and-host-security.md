---
trigger: glob
description: 修改插件契约、内置插件、提交通道或桌面服务端鉴权（lib/plugins、plugins/builtin、lib/submission、local/server.ts、desktop/mygo）时的架构隔离与安全规范
globs: "**/lib/plugins/**/*.ts, **/plugins/**/*.ts, **/scripts/builtin-plugin-files.mjs, **/lib/submission/**/*.ts, **/local/server.ts, **/desktop/mygo/*.go, **/desktop/mygo/*.m"
---

# 插件契约与宿主安全隔离规范

## 1. 通用开源宿主与插件扩展点边界

- **宿主零私有耦合**：`lib/`、`local/`、`components/` 开源宿主必须保持绝对通用；任何特定城市/平台的材料规格、登录引导与报文传输必须封装在 `platform.material@1` / `platform.transport@1` 等扩展点（定义于 `lib/plugins/contracts.ts`）中，严禁在宿主硬编码私有端点或 `ADMIN_TOKEN` 字面量。
- **内置插件哈希清单同步**：新增、删除或拆分 `plugins/builtin/<folder>/` 下的插件及 `.ts` 辅助文件时，必须 1:1 同步更新 `plugins/builtin/index.ts` 与 `scripts/builtin-plugin-files.mjs`（覆盖 `__MYGO_BUILTIN_HASHES__`）；内置插件代码禁止使用不安全非空断言（`foo!.bar`），改动后必跑 `node --test --experimental-strip-types tests/repo-invariants.test.ts`。

## 2. 桌面 WebView 回环隔离与文件访问鉴权

- **WKWebView 网络与会话锁定**：保持 WKWebView 流量严格收敛于本地回环守卫（`webview_loopback_guard.go` / `webview_lockdown_darwin.*`）；变更本地 API 时不得绕过 `mygo_web_session` 会话校验。
- **原生媒体路径零泄漏**：`/api/local/desktop/mygo-native-source` 等原生桥接接口必须同时校验 `x-accidant-mygo-native-token`、已索引 `videoId` 与实时文件 `fingerprint`（含符号链接父目录拦截），严禁接受前端传入的裸文件路径或向浏览器响应泄漏未索引宿主路径。
- **系统隐私合规**：严禁读取 macOS 私有 `TCC.db` 或调用私有 `TCCAccessPreflight` API；分发签名严禁使用 `codesign --deep --sign -`。
