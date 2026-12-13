# 桌面签名与权限验收

macOS 隐私授权会记录应用的代码签名要求。正式包和测试包都使用固定证书，通过签名脚本从内到外签名；不使用 `codesign --deep --sign -`。

## 本机配置

运行 `pnpm desktop:signing` 选择并固定本机证书。多张证书时，用 `ACCIDANT_MAC_SIGN_IDENTITY` 指定完整 SHA-1 指纹后运行该命令。固定配置默认位于 `~/Library/Application Support/证据台/build-signing.json`，跨 checkout 和 worktree 复用，只有证书指纹，不包含私钥。

Developer ID Application 证书用于正式分发；Apple Development、Mac Developer 或明确指定的本地自签名证书用于本机使用。本机签名禁用网络时间戳，Developer ID 保留安全时间戳。缺少配置、证书不可用、签名不完整或证书不匹配时停止打包或安装，不会选择其他证书继续。

`ACCIDANT_DESKTOP_SIGNING_CONFIG` 可指定另一份配置。显式设置 `ACCIDANT_MAC_SIGN_IDENTITY` 会覆盖本机配置，但仍须通过旧版签名要求的兼容检查。需要更换固定证书时，先确认新版身份，再显式更新配置；身份不兼容时需添加 `--allow-signing-migration`，并重新授权一次。

## 首次迁移

1. 保存并完全退出证据台。
2. 运行 `pnpm desktop:package -- --production`（或使用 `node desktop/mygo/package.mjs --production`）。
3. 在“系统设置 → 隐私与安全性 → 完全磁盘访问权限”中移除旧的证据台条目。
4. 重新添加 `/Applications/证据台.app`，开启权限后重新打开应用。
5. 在平台提交登录页点击“重新检测”或“重新读取”。

正常更新运行 `pnpm desktop:package`。打包器验证完整签名、实际证书指纹和旧版 designated requirement；安装器在替换前再次验证复制后的完整应用。测试客户端继续使用独立 bundle ID，不继承正式版的数据或授权。

## 升级验收

1. 生成 A 版并安装，记录签名要求并授权，确认实际微信本地读取成功。
2. 更改应用资源或版本号，使用同一证书生成 B 版，确认内容哈希已变化。
3. 用 `codesign --verify --deep --strict --test-requirement '=旧版要求' 新版.app` 验证 B 版满足 A 版的身份要求。
4. 正常覆盖安装 B 版，从 Finder 打开，确认实际读取成功且无需重新授权。
5. 使用另一个证书生成候选包，确认默认安装被阻止；不向正式系统权限列表添加该候选包。

`ACCIDANT_DESKTOP_BUILD_VERSION` 可设置独立构建号，便于生成两版内容不同但 bundle ID 相同的应用；默认使用 `package.json` 的版本号。

使用 `node --test --experimental-strip-types tests/desktop-signing.test.ts` 可在临时目录中验证签名要求解析与临时签名拒绝逻辑，不改动系统隐私设置；完整权限保留验收仍需执行前四步。

## 权限结果

通过实际目录枚举和读取脚本判断本次操作是否成功，不读取 TCC 数据库，也不使用私有 TCC API。界面区分存储不存在、访问被拒绝、读取器不可用、读取超时、记录格式异常和缺少登录态。`EACCES` / `EPERM` 表示访问被拒绝，不等同于设置中的开关未开启。

访问被拒绝时显示“打开 macOS 隐私设置”“重新检测”和“已开启，仍然无法读取？”说明。错误响应只包含稳定错误码与固定说明，不包含 token、原始脚本输出或本地数据路径。手动更新登录态仍可使用。

对外分发时还需使用 Developer ID、完成 Apple 公证并附加公证票据；本机 Apple Development 签名通过并不代表可对外分发。
