# O

**工具可以换，项目不用从头再来。**

O（原名 ALL）是给同时使用多款 AI 工具的人做的本机会话工作台。昨天在 Grok Bot 定方案，今天在 Codex 改代码？O 把已授权的会话放回同一个项目，帮你找到上次做到哪、该回哪个工具继续。

[在线产品介绍与演示](https://weituo470.github.io/O/) · [研发路线图](docs/ROADMAP.md) · [开发与验收状态](STATUS.md)

![O 的工作主线河图：现实世界活动、软件开发、元认知三条主线共用一条时间轴](site-intro/assets/work-river.png)

## 现在能做什么

**跨工具续接。** 在主线浏览项目，在「手边」搜会话，或从首页的「可能想继续」直接回去。能打开原会话就打开；只支持定位的工具会明确标出。[来源与支持范围](docs/qa/PROVIDERS-022.md)

![「可能想继续」推荐 Codex、DeepSeek Harness 和反重力中的会话](site-intro/assets/resume-sessions.png)

**随时问总管。** 找项目进展、看交接简报、核对依据；缺关键信息时，能向你补问。总管可配置 DeepSeek、Claude 或自定义 OpenAI 兼容接口，不强制登录 ChatGPT。[模型配置与验收](docs/qa/STEWARD-MULTI-API.md)

<img src="site-intro/assets/steward-chat.png" alt="O 的总管对话：根据缺失信息主动补问，并给出可选回答" width="450">

**留住交付记录。** 用任务卡保存成果、耗时和评分；自评与人工评分分开，分数不等于验收。[评分采集范围与验证](docs/qa/AUTO-TASK-RATINGS.md)

截图来自桌面开发版，使用演示数据。O 默认不扫描真实会话；由你选择要接入的本机来源。

## 本地试跑

当前以 **Windows 开发版**为基线；Windows／macOS 好友试用包尚未发布。无需登录或接入会话，即可在隔离的示例工作区体验。

需要 Node.js 24.13+ 和 pnpm 10.16.0。在仓库根目录运行：

```powershell
pnpm install --frozen-lockfile
pnpm dev:fixture
```

用 `pnpm dev` 启动普通开发工作区。更多命令见[开发入口](START-HERE.md)。
