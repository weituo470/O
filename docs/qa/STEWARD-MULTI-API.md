# O 总管：模型连接

## 怎么用

1. 点总管输入框下方的「模型连接」。如果已在使用旧 Codex 通道，先点现有模型按钮，再点「API 连接」。
2. 选 API 类型，填写连接名称、API Key 和供应商给出的模型 ID。自定义服务填 **Base URL**（例如 `https://example.com/v1`），不要附加 `/chat/completions`。DeepSeek 和 Claude 模板固定使用官方 API 地址；不会读取其它客户端的登录状态或密钥。
3. 点「测试连接」，确认对应模型能返回文字。测试不保存配置、不读对话、不带图片；供应商可能计费。
4. 点「保存并设为默认」，或先「仅保存」，再从列表点「设为默认」。普通聊天会使用该连接；本机查会话等功能不需要模型。默认连接删除或停用后不会自动改用其他通道。

| 接入 | 协议 | 说明 |
| --- | --- | --- |
| DeepSeek | [Chat Completions](https://api-docs.deepseek.com/api/create-chat-completion/) | 对 `deepseek-flash`、`deepseek-v4-pro` 提供文档列出的思考设置；其它 ID 跟随模型。 |
| 自定义 OpenAI 兼容 | [Chat Completions](https://developers.openai.com/api/reference/resources/chat) | 支持带路径前缀的 HTTPS；HTTP 仅允许本机回环。只支持 Chat Completions，不支持仅提供 Responses 的网关。测试请求限输出：通用网关用 `max_tokens`，OpenAI 官方地址用 `max_completion_tokens`；普通请求不强制 JSON mode。 |
| Claude | [Messages API](https://platform.claude.com/docs/en/api/messages/create) | 使用 Anthropic API Key，不使用 Claude Desktop 登录，也不把桌面订阅当 API 额度。 |

接口不提供模型目录时直接手填模型。图片功能要按模型勾选，测试连接只验文字，不把可发送图片等同于模型已能识图。不转发 API 重定向，不重试、不换模型或供应商，不把图片悄悄改成纯文本。

默认每条 API 连接只发本轮消息、附件与总管基本指令。连接单独勾选「允许附带…」后，才加入最近聊天以及在 O 中另行授权的个人资料、确认记忆或项目摘要。切换后不会丢本机聊天；接收方、请求型号、回报型号与费用入口分别展示。修改 Base URL 不沿用原 Key。API Key 使用 [Electron safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage) 加密，独立于工作区、总管 SQLite 和云备份；密钥无法安全保管时不回退到明文。暂未把模型凭据做成可跨设备同步的资料。

## 不打包的验收

- 2026-11-28：Windows 类型检查通过；最新多 API 专项 7/7。另跑过不新增安装包的回归（不运行 `m4.test.mjs`）：235 通过、6 项按需测试跳过、0 失败。未用真实 Key，未修改已安装 O，未生成或发布安装包。
- `pnpm typecheck`、`pnpm qa:steward-api`。合同测试覆盖两个协议、重定向、401/429、无效大响应、取消、密钥隔离、默认持久化和图片格式。
- Windows Electron 隔离测试用空用户目录和本地模拟服务，不连真实供应商、不依赖可发现的 Codex、不花额度。覆盖三个模板实际 UI 操作、测试失败不自动保存、系统加密、重启解锁、过期界面不得错发、Claude PNG 真正进入 Messages 请求、按连接许可附带上下文、删除默认不回退。
- 发包前另验：拿测试者自己持有的密钥，在 Windows 与 macOS 重复三个入口的真实文字回合；至少一个非 GPT 模型用合成图回答可核验的内容。另验 macOS 钥匙串授权、重启读取、错误密钥与断网。不要在对话或日志记录真实密钥。
- 若要用源码手验，可在项目目录运行 `pnpm dev`（默认使用 `.local/dev-data`，不同于已安装应用）。在应用中填测试用凭据，请勿通过聊天发送。需要完全新安装的环境可先指定一个新的 `ALL_DATA_DIR`，不要复用正在运行的工作区。
