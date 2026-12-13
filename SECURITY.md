# Security Policy

## 本地数据与安全边界

- 证据台默认以本地优先（local-first）运行：原始视频、照片与索引数据库仅保留在本地，不自动上传。
- 插件系统的敏感凭证与授权票据均保存在权限为 `0600` 的宿主私有存储中（`private/plugin-secrets.json`），不暴露给浏览器渲染层或第三方 QuickJS 沙箱。
- 外部社区插件（`.zip` / 本地目录）默认仅能在受限 QuickJS WASI 沙箱中运行，强制校验声明域名白名单（禁止私有网段 SSRF 与 HTTP 重定向）、图像裁切额度以及权限增量确认。
- 需要更高系统权限的原生提交适配器（`runtime: "trusted-signed"`）仅接受官方 Ed25519 公钥签名、哈希一致且具备有效授权票据的受控扩展包；本地未签名导入无法启用该运行模式。

## 安全漏洞反馈

请勿在公开 Issue 中直接披露可复现的漏洞细节、私有凭证或真实个人隐私数据。发现安全问题请通过 GitHub Security Advisories（Private Vulnerability Reporting）或联系仓库维护者私密提交，我们会在核实后尽快修复并更新市场撤销列表（`revokedHashes`）。
