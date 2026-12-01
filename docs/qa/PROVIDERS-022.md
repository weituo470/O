# Grok Bot / DSH：会话定位验收

**桌面交付 0.2.2**：`pnpm typecheck`、`pnpm release:win:local` 均退出 0。全量 61 项中 59 通过、0 失败；跳过可选的桌面热键实体输入测试与可见 Explorer 选中文件测试。DSH 的跨进程真 UIA 测试、官方 Desktop loader 测试、Grok Bot 原厂路由测试及 Windows Terminal 回归已启用并通过。旧事项测试曾因自己发出的托盘跳页与表单操作竞态失败；分离托盘唤起后该用例连续 5/5 通过，再全量通过。

发行物 `ALL-0.2.2-win-x64-9d5aac55ed`，ZIP SHA-256 `a0e11ecce212161bb1acc0c8a227ba8e058bce19e33fa42c22fde13d31119d24`。桌面 ALL.lnk 指向该版本；已安装的适配器、扩展及安装脚本与本次构建比对一致。只读检查确认本机真实 DSH 兼容、其扩展尚未安装，等待使用者首次明确授权。

2026-11-24。本文记录本轮开发证据，不替代 [v0.2.1 的 Codex 历史交付](CONTINUE-021.md)，也不代签真实应用到达、全量回归或安装验收。

| 操作 | 能据此确认 | 不能据此确认 |
|---|---|---|
| 定位 Grok Bot | 安装身份、账户与数据目录匹配后，向该客户端发起指定 Bot ID 的打开请求。后备卡给出 Bot ID、时间和本机缓存范围。 | Bot 的某条对话或消息已被渲染；本机缓存包含全部云端历史。 |
| 在 DSH 选中原会话 | 使用已授权的默认来源和另行确认启用的本地扩展。桌面识别、来源根、唯一会话、主视图回执全部匹配才报已选中。 | 没有回执不能算成功；不自动恢复归档、不创建新会话、不发消息。 |
| 定位 DSH 原会话文件 | 在授权来源里核对规范化 ID、原工作目录及日志头；有唯一可核实文件时，请求资源管理器选中它。卡片可显示原生 ID 和文件位置。 | DSH 已打开、原聊天可输入、会话已经恢复。核实失败不猜路径。 |
| 示例 / 复制 | 示例不做原生调度；复制是用户单独触发、针对选定来源的后备动作。 | 打开了任何外部来源，或已到达某个会话。 |

## 为什么 DSH 使用扩展而不是发会话链接

本版带一个可撤销的离线 DSH desktop 扩展。启用只修改当前用户 desktop profile 的 bundle 列表和 ALL 自己的插件文件；保留原 manifest 备份，不编辑用户 YAML。DSH 正在使用配置时，先保存工作、退出，再在 ALL 确认。生产安装不在开发测试中替用户执行。

扩展调用 DSH 的 uiWorkspace.openSession；输入只接受已存在的本地普通非归档 ID。Windows 只调用扩展自己的辅助功能控件，不按标题猜测、不给聊天输入框发键盘消息。若控件不就绪或缺少确切回执，不自动重试、不把打开资源管理器当成打开会话。移除：更多 → 会话目录 → 管理来源权限 → DSH 原会话跳转扩展 → 移除扩展。

**手边的 Windows 托盘边界（2026-11-30）**：DSH Desktop 关闭窗口和退出进程不同。旧适配器在进程仍在、窗口已隐藏时，既不走冷启动，也不能读取隐藏窗口的跳转控件。用户主动点击普通会话时，应先经已验证的 DSH 单实例机制显示现有窗口，再按完整会话 ID 定位；单实例唤醒不是打开原会话的证明。若索引记录与唯一的原会话文件无法核对，O 应指明失败在文件核对阶段，不应要求重装扩展。[DSH 官方桌面说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/desktop/README.md#closing-the-window-and-quitting)

真机复验：让 DSH 先停留在另一会话，并分别在**窗口可见**和**收进托盘**两种情况下，从 O「手边」点击同一普通会话。两次都要核对 DSH 桌面主视图显示的确为同一个目标 ID；只把窗口唤醒、只选中同名项、只打开文件或创建新会话都不通过。此步骤会改变用户当前窗口，不随正常回归或更新自动运行。

以下说明基于 DSH Desktop 0.2.0-rc.2 与 npm CLI 0.1.0-rc.7 的软件行为，版本变更后应复验。

- Desktop 发布包的入口识别 `dsh://open`（可有尾斜杠），动作是将主窗口带到前台；会话行则调用应用内部的 `uiWorkspace.openSession(sessionId)`。没有核实可供外部应用使用的会话链接。[官方 Desktop 说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/desktop/README.md)和[Workspace 用户操作](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-workspace/README.md)分别说明这两个边界。复制 ID 不等于复制可打开的 URL。
- npm CLI 的帮助虽有 `--profile tui --resume <id>` 示例，但 `--resume` 属于需另装的终端界面，不是 launcher 或默认 Web 的能力。不能仅凭 CLI 参数声称原桌面会话已打开。
- Web 启动入口对应整个 Web GUI，官方文档描述的是启动 URL 和会话侧栏，不是带原会话 ID 的通用浏览器链接。[官方 Web 说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/bundle/web-app/README.md)。没有取启动凭证、尝试私有端口或通过调试接口操控 DSH。以上结论只针对核对过的版本，不是说 DSH 永远无法提供会话深链。

## 可重复的界面验收

在 ALL 根目录运行：

```powershell
pnpm build
pnpm exec tsc -p tsconfig.renderer.json
node --test tests/provider-ui.test.mjs
```

主界面三种情形（备份文件定位、演示、DSH 扩展已启用）在真实 ALL Electron 窗口各验四条合成记录，通过 3/3。索引、主进程、preload、renderer 和来源适配器参加；系统启动、文件选中、剪贴板在这层替换。其他分层验证如下：

- Grok Bot 1.2.3：安装身份与签名通过核验；在固定版本官方程序包的实际解析器、分发器中，两条不同 Bot 链接均把精确目标传给聚焦方法。账号切换和无效来源不会派发。
- DSH Desktop 0.2.0-rc.2：使用随安装版提供的官方 loader 组合临时 profile，测试启用、重复启用、保护原配置和撤销还原。
- 隔离 Windows 桌面：本版的真实插件和 React/ReactDOM 加载到 Electron，DSH 会话服务使用合成状态。由生产 Windows UI Automation 适配器展开侧栏，依次选中两条**同名不同 ID** 的目标，独立宿主事件与回执相符；错误根、控件组外的伪造回执和中途撤权均不能产生成功结果。未使用调试端口、用户剪贴板、私人数据或模型请求。
- 人工验收：先在 Grok Bot 停留在另一只 Bot，再从 ALL 打开目标；需要精确核对时，原工具 Share 链接末段是 Bot ID。DSH 第一次明确启用扩展后，依次从 ALL 选两条**已有**会话，在 DSH 核对主视图；不需输入消息。此前用户已确认的是 Codex 跳转，以上新入口不代签私人会话实测。
