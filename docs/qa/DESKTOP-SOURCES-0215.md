# Antigravity 与 Claude 桌面版 · v0.2.15

- Antigravity：默认路径 `%USERPROFILE%\.gemini\antigravity`。只有用户允许后才打开 `conversation_summaries.db`，读取根会话的标题、时间、ID；不读取全文表、工作目录、登录或其他存储。SQLite 以只读模式读取 WAL 中的新会话。打开结果时提供定位信息；[Google 官方桌面查找方法](https://antigravity.google/docs/search/)是在应用里按 Ctrl+K 并选中原标题，ALL 不假定有经过验证的桌面跳转 URI，也不调用 CLI 来复制桌面会话。
- Claude 桌面版：走 [Claude 官方普通 Chat 导出](https://support.claude.com/en/articles/9450526-export-your-claude-data)，解压后选择含 `conversations.json` 的目录。只在 ALL 保留会话标题、时间、ID 等索引，不复制消息正文或读取其他导出数据；不读 Claude 的登录状态、凭据、Cookie 或缓存。显式点「在网页打开 Claude 会话」才交给系统浏览器；链接为固定域名、固定路径加校验后的导出 UUID（[Anthropic 官方 Chat URL 示例](https://platform.claude.com/docs/en/api/http/compliance/apps/chats/list)）。网页登录和是否存在该会话由用户账户决定。
- 更新：Antigravity 随 ALL 刷新索引。Claude 不自动抓取云端；用新导出的同名文件覆盖后刷新，或在来源权限中更换导出目录。旧来源停用后不会继续读取；总管无权读取这两项的正文。
- 验收：`pnpm typecheck`；`pnpm build` 后运行 `node --test tests/new-desktop-sources.test.mjs`。覆盖 WAL 读取、拒绝文件链接、导出格式和去重、只持久化元数据、真实 Electron 授权与搜索、复制定位、精确 URL 及停用。升级保留 v5 来源授权；备份工具接受已有 v5 和新版 v6。

v0.2.15 全量回归：158 项中 152 通过、0 失败、6 跳过。索引接入与真人会话定位属于不同验证范围。
