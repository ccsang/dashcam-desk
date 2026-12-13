# 维护与开发指南

[English](CONTRIBUTING.md) | **简体中文**

本指南记录 **证据台** 仓库维护者日常拉代码、改功能、本地打包、跑测试以及保持开源仓与私有插件市场仓边界干净的标准流程。

---

## 1. 本地环境一次配齐

在 macOS 上确认已安装以下工具：

```sh
brew install node pnpm go ffmpeg exiftool
```

版本要求：
- **Node.js** `>= 22.19.0`
- **pnpm** `11.x`
- **Go** `>= 1.27`
- **ffmpeg / ffprobe / exiftool** 可直接在终端调用

安装依赖并准备本地环境变量文件：

```sh
pnpm install --frozen-lockfile
cp .env.example .env.local
```

---

## 2. 日常开发与调试

### 改前端、后端或插件核心

- 快速开发联调：
  ```sh
  pnpm dev
  ```
- 只要改动了 `local/server.ts`、`plugins/builtin/**`、`lib/plugins/recipe-worker.ts`，或准备打桌面包前，必须重新构建本地产物：
  ```sh
  pnpm build:local
  pnpm start
  ```

### 改原生桌面壳或测完整插件市场

```sh
pnpm build:local
pnpm desktop:package
```

默认打包出来的是隔离测试通道，不会写入或影响你的日常生产数据库；如需构建绑定共享数据库的正式签名包，请使用：

```sh
node desktop/mygo/package.mjs --production --shared-database <数据库路径> <输出目录>
```

---

## 3. 推送代码前必跑的 4 项检查

与 [`.github/workflows/ci.yml`](.github/workflows/ci.yml) 完全对齐，每次提交并推送到 `main` 前建议跑一遍：

```sh
pnpm typecheck
(cd desktop/mygo && go test -count=1 ./...)
pnpm test
pnpm build:local
```

如修改了样式或较多代码文件，可顺手跑静态检查：

```sh
pnpm lint
```

---

## 4. 新增或修改插件的开发要点

### 修改内置插件

- 所有能力接口定义均位于 [lib/plugins/contracts.ts](lib/plugins/contracts.ts)。
- 新增或增删内置插件依赖的辅助文件时，务必同步更新 [scripts/build-local.mjs](scripts/build-local.mjs) 中的 `pluginFiles` 映射表，确保构建时注入的内置哈希覆盖所有相关源码文件。

### 调试第三方沙箱插件

- 准备包含 `manifest.json` 和入口代码的文件夹或压缩包。
- 可直接在桌面客户端「插件 → 导入本地包」实时加载并测试；自动化测试写法可参考 [tests/plugin-market.test.ts](tests/plugin-market.test.ts)。
- 需要联网的插件必须在 `manifest.json` 显式声明允许域名（仅允许精确公网 HTTPS 域名，禁止私钥硬编码，统一交由宿主管理与注入）。

---

## 5. 开源与闭源边界约定

- **严禁入库的内容**：真实行车记录仪素材、真实车牌号码、个人 GPS 轨迹、生产数据库文件、签名私钥及后台管理口令。
- **受控插件独立维护**：需要审核激活码或涉及特定第三方提交接口的插件与后台服务统一维护在私有仓库中，编译后通过 `plugins.xxstudio.xyz` 发布签名扩展包，不合并进本公开仓库。
- **核心保持通用**：禁止在宿主核心代码内硬编码特定城市的材料限制或第三方提交端点。

---

## 6. 自动构建与发布 Release

[`.github/workflows/release.yml`](.github/workflows/release.yml) 会自动在 macOS Apple Silicon (`arm64`)、Intel (`amd64`) 与 Windows (`windows-amd64` 便携 `.zip` + NSIS 安装器 `.exe`) runner 上并行打包客户端，生成 `SHA256SUMS` 与构建溯源凭证，采用「先 Draft 上传产物再一次性公开」的安全发布策略，并在配置了 Webhook 时自动发送 Discord 通知。

### 触发方式

- **安全干跑测试（不对外发布）**：在 GitHub Actions 页面手动运行 **Release** 工作流，保持 `publish` 为默认 `false`，即可验证打包并下载编译产物。
- **正式发布新版本**：推送以 `v` 开头的版本 tag：
  ```sh
  git tag v0.2.0
  git push origin v0.2.0
  ```

### 需要配置的 GitHub Actions Secrets

在仓库 **Settings → Secrets and variables → Actions** 中按需配置（未配置证书时将自动降级为临时 ad-hoc 签名并跳过公证，仍可正常运行构建流程）：

| Secret 名称 | 用途 | 是否必填 |
| --- | --- | --- |
| `MAC_CERTIFICATE_P12` | `Developer ID Application` 证书导出 `.p12` 后的 Base64 内容 | 可选（未配则降级 ad-hoc 签名） |
| `MAC_CERTIFICATE_PASSWORD` | 导出 `.p12` 时设置的保护密码 | 配置 `MAC_CERTIFICATE_P12` 时必填 |
| `APPLE_API_KEY_P8` | App Store Connect API `.p8` 私钥内容（原文或 Base64 均可），用于苹果公证 | 推荐（正式公证用） |
| `APPLE_API_KEY_ID` | App Store Connect API Key ID | 与 `.p8` 配套 |
| `APPLE_API_ISSUER` | App Store Connect Issuer ID (UUID) | 与 `.p8` 配套 |
| `APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID` | 备选 Apple ID 专属密码公证方案（若不用 API Key） | 可选备选 |
| `DISCORD_RELEASE_WEBHOOK_URL` | Discord 频道的 Release 通知 Webhook 地址 | 可选（未配则自动跳过） |
