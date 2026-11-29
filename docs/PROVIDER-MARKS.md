# 会话来源图标

主线画布的图标只说明“这个会话来自哪种工具”。它们不是 ALL 的商标，也不表示供应商为 ALL 背书。图标保留原色和比例；节点边框/连线承担主线颜色，图标本身不会染色。

Windows 托管安装时，`scripts/provider-marks.ps1` 仅从当前设备的指定应用程序安装资源生成五张小 PNG。不会读取账户信息、会话、工具配置或插件；不会启动第三方应用或联网下载图标。PNG 仅保存在该机器 ALL 安装版本的 `resources/app/dist/renderer/provider-marks/` 中，**不随源码或便携压缩包重新分发**。缺少源、未使用托管安装、或遇到目录联接等异常情况时显示清晰的文字简写，而非冒用其他品牌图形。

| ALL 来源 | 采用的本机原生图像 | 没有图像时 |
| --- | --- | --- |
| Codex | OpenAI.Codex 官方 MSIX 中独立的 `codex-app-ga-logo.*.png`（蓝紫终端）；部分整合版本如不含独立图像，使用同一官方安装包的应用磁贴 | Cx |
| DeepSeek Harness | 桌面安装的 `resources/icon.png`，即 [DeepSeek Harness 官方的桌面图标](https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/desktop/README.md) | DS |
| Grok Bot | Grok Bot 桌面应用所带的机器人图像；不使用 Grok 网页聊天的 X 标 | G |
| Google Antigravity（反重力） | Windows 应用自带的渐变拱形产品标识 | AG |
| Claude 桌面版 | Anthropic Claude 官方 MSIX 的原生桌面磁贴 | Cl |

产品/品牌参考：[OpenAI 品牌](https://openai.com/brand/)、[Grok Bot](https://docs.x.ai/grok-bot/get-started)、[Google Antigravity](https://antigravity.google/)、[Claude Desktop](https://claude.com/download)。这些图像的权利属于各自所有者；第三方代码许可证不会给 ALL 的用户另外授予这些商标的使用权。

## 隔离验收

`tests/provider-marks.test.mjs` 会建立仓库 `.local/` 下的隔离渲染目录，用 `-Synthetic` 生成测试色块，验证五个文件、PNG 界限、错误目标/链接拒绝、缺图后显示简写。这个开关不能用于实际安装目录；不会为测试读取已安装工具。要在开发机检查本机应用的真实图像，可针对同样的隔离 renderer 去掉 `-Synthetic`；只允许受管版本或 `.local/` 下的隔离 renderer，不能对源码、开发构建或压缩候选执行。
