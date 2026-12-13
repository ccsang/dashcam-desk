# 参与贡献（Contributing）

欢迎向 Dashcam Desk / 证据台 提交代码、文档或插件适配器改进！

## 开发环境要求

- macOS（MyGo 原生桌面与 Apple Vision 识别需要；核心 Node 服务可在 Unix/macOS 上运行测试）
- Node.js `>= 22.19.0` 与 `pnpm`
- Go `>= 1.27`（用于构建或修改 `desktop/mygo`）
- `ffmpeg`、`ffprobe`、`exiftool`

## 开发与校验流程

1. 准备本地环境并安装依赖：
   ```sh
   pnpm install
   cp .env.example .env.local
   ```
2. 提交 PR 前请确保通过核心检查：
   ```sh
   pnpm typecheck
   pnpm test
   (cd desktop/mygo && go test -count=1 ./...)
   ```
3. 安全与隐私约定：
   - 请勿提交真实行车记录仪素材、真实车牌号码、个人位置坐标、私钥或任何第三方平台非公开接口协议逆向代码。
   - 请确保插件能力均通过 [lib/plugins/contracts.ts](lib/plugins/contracts.ts) 定义的标准扩展点接入，禁止在宿主核心硬编码特定城市或特定第三方提交端点。
