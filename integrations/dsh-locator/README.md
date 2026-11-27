# ALL · DSH 会话定位侧栏

这是可选的本地静态客户端扩展，针对 Windows 版 DeepSeek Harness Desktop `0.2.0-rc.2`。它不负责安装自己，也不向终端启动器或 Web 应用提供通用深链。没有 Node 运行依赖或外部服务。

启用后在 DSH 侧栏底部输入**完整原生会话 ID**，再点“打开”；如 ID 以 `session-` 开头，请保留前缀。只接收 DSH 当前运行实例列表中已存在、非空、非归档的普通会话或分叉，不从标题推测目标，也不尝试子代理父地址。没有匹配项时不会创建聊天或发送消息。

**回执只代表已选中**，不代表历史已渲染完毕。插件调用公开服务 `uiWorkspace.openSession(id)` 一次，并至多等待 1.5 秒：仅当主视图唯一保留对象就是该 ID，且当前没有其他活动面板时显示 `ALL selected:<完整 ID>`。选择变动、输入变化、超时、卸载等都会撤销尚未生效的确认；再次选中某个旧 ID 不自动复活旧回执。

### 发布结构与边界

- `index.js` 的 Host 入口为空；`package.json` 的 `dsh.bundle.patch` 对应 `cordis.patch.yml`，`dsh.client` 与 `exports["./client"]` 暴露浏览器端预编译格式。只用 DSH 供应的 React，不自带或下载 React。
- `client.js` 通过模块加载器注册为 `all-dsh-locator`，在根级列表槽 `sidebar.footer.action` 提供控件，使用 `sessions.list`、`workspaces.list`、`layout.panelInfo` 和 `uiWorkspace`。这些契约已与该版安装包核对；[官方模块文档](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/client-modules.md)与[工作区文档](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-workspace/README.md)用于了解结构，其他版本仍需重新验证。
- 经用户授权的安装器使用 JSON 字符串编码，将 `client.js` 中**唯一**的根目录哨兵字面量替换为经核对的 DSH 根。不应把未替换的模板当成已启用版本。侧栏公开显示该绑定，以便用户和辅助技术核对；它不是用户身份凭据或防伪签名。
- 不使用网络、文件系统、剪贴板、全局键盘、调试接口或 Host 插件输入。Windows UI 自动化只能经本机公开控件交互，不能仅凭进程启动或应用前台状态宣告续接成功。

在 ALL 根目录运行 `node --test tests/dsh-extension.test.mjs`：验证真实 React 静态无障碍标记、交替选中、时限和失效条件。此项测试不安装扩展，不是真实私人会话到达签收。
