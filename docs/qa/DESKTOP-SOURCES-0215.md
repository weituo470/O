# Antigravity 与 Claude 桌面版 · v0.2.15

- Antigravity：默认路径 `%USERPROFILE%\.gemini\antigravity`。只有用户允许后才打开 `conversation_summaries.db`，读取根会话的标题、时间、ID；不读取全文表、工作目录、登录或其他存储。SQLite 以只读模式读取 WAL 中的新会话。打开结果时提供定位信息；[Google 官方桌面查找方法](https://antigravity.google/docs/search/)是在应用里按 Ctrl+K 并选中原标题，ALL 不假定有经过验证的桌面跳转 URI，也不调用 CLI 来复制桌面会话。
- Claude 桌面版：走 [Claude 官方普通 Chat 导出](https://support.claude.com/en/articles/9450526-export-your-claude-data)，解压后选择含 `conversations.json` 的目录。只在 ALL 保留会话标题、时间、ID 等索引，不复制消息正文或读取其他导出数据；不读 Claude 的登录状态、凭据、Cookie 或缓存。显式点「在网页打开 Claude 会话」才交给系统浏览器；链接为固定域名、固定路径加校验后的导出 UUID（[Anthropic 官方 Chat URL 示例](https://platform.claude.com/docs/en/api/http/compliance/apps/chats/list)）。网页登录和是否存在该会话由用户账户决定。
- 更新：Antigravity 随 ALL 刷新索引。Claude 不自动抓取云端；用新导出的同名文件覆盖后刷新，或在来源权限中更换导出目录。旧来源停用后不会继续读取；总管无权读取这两项的正文。
- 验收：`pnpm typecheck`；`pnpm build` 后运行 `node --test tests/new-desktop-sources.test.mjs`。覆盖 WAL 读取、拒绝文件链接、导出格式和去重、只持久化元数据、真实 Electron 授权与搜索、复制定位、精确 URL 及停用。升级保留 v5 来源授权；备份工具接受已有 v5 和新版 v6。

v0.2.15 全量回归：158 项中 152 通过、0 失败、6 跳过。索引接入与真人会话定位属于不同验证范围。

## 反重力桌面原会话跳转核对 · 2026-11-30

Windows 上核对的 Antigravity App 为 2.36.0。系统注册了 `antigravity://`，这只表明它能接收该协议；不能证明 `/c/<id>` 或其他猜出的路径能打开已有的本地会话。[Google 发布说明](https://antigravity.google/docs/changelog) 列出的深链用途包括打开市场条目和准备一段**新**会话。v2.35 引入的 Conversation Management API 在本机随附的官方 `conversations` skill 中列出了创建、列表、查询、更新、删除五类方法，未列出切换桌面选中会话的方法。核对时未调用 API 或读取聊天正文。

[CLI 的恢复与导入说明](https://antigravity.google/docs/cli/commands/resume)区分恢复终端线程与把桌面会话复制到 CLI。O 不自动导入、发消息、启用远控或模拟按键。没有已验证的原会话打开方式时，只给手动定位：[反重力桌面会话搜索](https://antigravity.google/docs/search)的默认快捷键是 Windows/Linux 的 Ctrl+K、macOS 的 Cmd+K。

验收真正的一键直跳需满足：有受支持的**原桌面**入口；授权、账户及目标仍有效；用户点击后能区分两个同名测试会话，打开正确 UUID；无法取得已选中目标的证据时，不显示“已打开”。仅有 OS 受理、应用进入前台、搜索列表出现或终端复制出另一段会话，均不算通过。当前测试覆盖定位以及不误报成功，不代表直跳已完成。

### 外部实现对照与同名会话复测（Windows）

| 参照 | 它实际做到什么 | 能否用在此处 |
| --- | --- | --- |
| [Google 官方插件深链](https://antigravity.google/docs/build-plugins#share-deep-links-to-your-plugin) | 从外面进入市场里的指定插件 | 不是选择已有会话的接口 |
| [Antigravity Conversation Manager](https://marketplace.visualstudio.com/items?itemName=boygr.antigravity-conversation-manager) | 在支持 VS Code 扩展的编辑器里切换会话 | 不能把 IDE 插件作为独立桌面 App 已实现的证明 |
| [OmniSession 的独立桌面端 RFC](https://github.com/bvolpato/omnisession/blob/main/docs/rfcs/010-antigravity-ide-target.md) | 已有只读来源；原生桌面目标仍是草案 | 与本项目的目标相近，不是可交付的跳转器 |

新增的索引到定位回归：造两条同名但 UUID 不同的根会话，选择较旧的一条，再让它变成最新，强制列表顺序对调。分别执行两条会话的打开动作；没有受支持的桌面通道时，两次都必须返回手动定位，各自只含所选 UUID，且不能触发外部应用。运行 `node --test --test-name-pattern="identically named" tests/new-desktop-sources.test.mjs`。这是 O 选对目标的验证，**不是**反重力切换成功的验证。

要验证供应商提供的新入口，优先索取空白测试会话菜单中“复制会话链接”或“在桌面打开”的证据；仅复制 ID、只读分享、唤起应用、打开浏览器都不算。不索取带签名的分享地址或私人聊天。后台通道若拒绝目标窗口，应停止，不以其他输入工具回退。

用户现场核对（2026-11-30，Windows 独立 App）：该会话的 `⋯ → Copy` 子菜单仅有 `Conversation Name`、`Conversation ID`、`Project Name`，没有复制原会话链接的选项。**结论仅限这个菜单**。其中的 ID 能用于人工验收：先确认桌面实际显示的会话，在对应的当前会话菜单复制 ID，与 O 最初所点目标比对；不能把复制动作本身当作导航。尚未验证桌面搜索框能否用完整 ID 精确检索，也未验证从 O 单击直达。
