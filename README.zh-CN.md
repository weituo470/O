# O — 本地优先的 AI 会话管理器

**工具可以换，项目不用从头再来。**

### [Live Demo](https://weituo470.github.io/O/)

[Roadmap](docs/ROADMAP.md) · [Status](STATUS.md) · [Releases](https://github.com/weituo470/O/releases)

[English](README.md) · 简体中文

O（原名 ALL）是给同时使用多款 AI 工具的人做的本机会话工作台。它把已授权来源的会话放回同一个项目，帮你看清上次做到哪、该回哪个工具继续。

![短演示：切换时间范围，选择 Grok Bot 或 DSH 会话，看看应该从哪里接着做](docs/assets/session-resume-demo.gif)

动图录自网页演示，使用合成数据，不打开真实会话。

## 现在能做什么

- **只记得主题，也能找会话。** 直接问总管；结果会说明工具、原会话 ID、命中依据，以及哪些来源没查到。[0.2.39 基线与已知问题](STATUS.md)

- **给多个 Agent 定同一条标准。** 在总管输入「全体都有！」，先预览再确认。回执分开显示哪些工具写了全局规则、哪些会话真的回答了。[支持范围](docs/STEWARD-BROADCAST.md)

- **问一个项目前后由谁负责、进展到哪了。** 每条结论可展开依据、就地纠错，还能一键把回答和原话保存为本地长图。没证据的地方保留「尚未核实」。[如何使用项目记忆](docs/PROJECT-MEMORY.md)

- **手边，就是找回旧会话的快捷搜索。** 也可以在主线拓扑中浏览项目，或从首页推荐直接回去。O 会区分「打开原会话」和「仅定位」。[支持的来源](docs/qa/PROVIDERS-022.md)
- **总管，就是可以问项目进展和交接的助手。** 可使用自己的 DeepSeek、Claude 或 OpenAI 兼容 API，配置 API 不强制登录 ChatGPT，也不要求安装 Codex。[模型配置与验收](docs/qa/STEWARD-MULTI-API.md)
- **留住交付记录。** 用任务卡记录成果、耗时和评分；Agent 自评和人工评分分开，分数不等于验收。[评分采集与边界](docs/qa/AUTO-TASK-RATINGS.md)

## 哪些数据留在本机？

![数据流：经授权建立的会话索引、项目记录和本机记忆留在设备上。主动发送时，文字和附件交给选中的 API；只有另行允许才携带项目或对话背景。](docs/assets/data-flow.zh-CN.svg)

搜索会话索引不调用模型。上图是自配 API 的流程；可选的本机 Codex 通道独立处理。[发送范围与密钥保存说明](docs/qa/STEWARD-MULTI-API.md)

## 从源码试跑

**公开开发基线为 Windows。** 当前公开预览仅提供源码，Releases 尚不提供 Windows 和 macOS 安装包。示例工作区不需要账号、API Key 或真实会话。

安装 pnpm 10.16.0 和 **Node.js 22.22+（22.x）或 24.13+**，在仓库根目录运行：

```powershell
pnpm install --frozen-lockfile
pnpm dev:fixture
```

[开发入口](START-HERE.md)

不支持 Node 20：源码和测试使用 Node 内置的 SQLite 与 Zstandard API。

## 许可证

O 的原创代码和文档采用 [MIT 许可证](LICENSE)。第三方素材与工具标志见[第三方声明](THIRD_PARTY_NOTICES.md)。
