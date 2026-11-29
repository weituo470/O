# 总管派任务 v0.2.22

- 在总管对话输入「给 Codex 开个新会话：检查 README」，或点下方「派任务」。明确的派单句先进入本机可编辑草稿，不当普通聊天发送，也不自动派单。
- 选定本机目录，审阅正文，确认派给 Codex。任务发送到一个新的、可持久化的 Codex CLI 会话，不续写旧会话，不复制总管聊天或个人记忆。使用本机官方 Codex 安装提供的 CLI，检查其 ChatGPT 登录，不切换 API；提交会消耗当时可用的 Codex 使用额度。
- 首版是只读沙箱，适用检查项目、诊断、梳理或列计划，不承诺写入仓库，也不提高项目的信任级别。只允许一次正在执行的派单；超时或退出 ALL 时不会自动重发。结果在 Codex 会话里，ALL 只保存最近 30 条回执，包括第一行标题片段、目录名、时间、状态和原会话 ID，不重复存储派单正文或结果全文。回执随本工作区数据保存。
- 只有 Codex 报告 `thread.started` 且含有效 ID，才显示会话已创建；只有报告完成且进程成功退出才记为本轮完成。完成不等同于用户验收。直接回开需要默认 Codex 来源有授权且收录此 ID，否则可复制 ID 在原工具核对。
- DSH、Grok Bot、Claude 桌面版、Antigravity 目前仅提供手工交接。复制不等于已发送。没有扫其他工具窗口，没有使用未公开接口，也不为收到收卡规则的其他 Agent 推断可派单。

协议参考：[Codex CLI 非交互模式](https://developers.openai.com/codex/noninteractive)。GitHub 只读核对过 [OpenAI Codex 仓库](https://github.com/openai/codex)；未安装额外框架。

隔离验收：`pnpm typecheck`，构建后执行 `node --test tests/delegation.test.mjs tests/delegation-ui.test.mjs`。主进程单元测试覆盖取消、窗口绑定、双发、回执分级和重启，Electron 测试覆盖从对话到派单起草、取消、确认、接收模拟 Codex 回执以及手工交接路径。验收不向真实订阅派任何任务。

Windows 最终结果：228 项，221 通过、0 失败、7 跳过。已核对本机 CLI 的命令行参数、ChatGPT 登录状态及新版桌面快捷方式，未使用真实模型执行任务。
