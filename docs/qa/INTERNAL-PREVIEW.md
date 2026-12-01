# O 0.2.25｜Windows 与 Apple Silicon 内部预览

这是内部验收候选，不是对好友正式发放的安装包。Windows 为 x64 便携 ZIP；Mac 为 Apple Silicon DMG。本轮不替换已安装的 O，不覆盖已有数据，也不发布 GitHub Release。

## 构建

- Windows：在对应架构的 Windows 上运行 `pnpm package:win`，路径和 SHA-256 见本地 `release/LATEST.json`。
- macOS：先用冻结的依赖运行 `pnpm build`。从 [Electron 官方发行页](https://github.com/electron/electron/releases)取得与 `package.json` 锁定版本一致的 `electron-v<version>-darwin-arm64.zip` 和 `SHASUMS256.txt`。在 Apple Silicon Mac 上运行 `pnpm package:mac <Electron ZIP> <SHA 清单> <输出目录>`。入口校验运行时归档，再用原生工具生成并验证 DMG；应用业已签为 ad-hoc，不是 Developer ID、公证或 App Store 签名。
- 压缩包或磁盘映像里的应用随附 Electron，不需要试用者安装 Node.js；Node 只供开发构建和验收。

## 验收

用 `node scripts/smoke-beta.mjs <已解包可执行文件>` 运行隔离检查；macOS 可执行文件在 `O.app/Contents/MacOS/O`。测试用空工作区、新进程和回环调试口，不读真实会话，不接触第三方模型：正常启动是 0 个来源、0 条会话；能打开示例入口和三个 API 模板，密钥框遮蔽；示例工作区查得到合成会话；两种模式均正常退出。

2026-11-29：Windows x64 从实际 ZIP 解包、macOS arm64 真机从实际 DMG 复制应用后均通过这套检查。Windows 的三路合成 API 验收另验证了连接测试、系统加密后重启读取和图片请求；Mac 本轮未验证钥匙串，也未用真实 API Key。

正式发放仍按[好友内测准入](FRIENDS-BETA.md)执行：真实 API 测试、真实来源原会话回开、Mac 钥匙串读写／重启、Windows 安装卸载与升级。Mac 版本不可把 Windows 专用的 Codex、Grok Bot 或 DSH 原会话跳转当作已支持。Windows 未做产品签名，Mac 未 Developer ID 签名和 Apple 公证；不要为运行候选包关闭安全检查。
