# 全局任务结算卡 · v0.2.17

本阶段只有一套交付规则，没有实验组、自动指派、胜负或自动晋升。后续 A 和 B 分属不同会话。交付或明确中止才附一次卡；闲聊、提问、审批中和子代理中间报告不出卡。严格格式要求/用户显式例外优先。

## 验收路径
1. 在「更多 → 任务结算卡 → 规则覆盖」点「为可配置的工具启用」。不覆盖原有指令；有冲突的目标跳过，逐项显示状态，可单项撤下。ALL 不重启第三方 Agent，也不向它们代发任务。
2. 在某个已配置工具**新开会话**，完成一个可验收的小任务。在原回复检查：①开工/首交/耗时 ②自评分及依据 ③token ④交付结果与证据 ⑤人评待填 ⑥状态与返工。没有实测用量填「未回报」而非 0；部分用量明确不完整。规则本身不能强制模型遵守，每个工具与账户/配置各有边界。
3. 如果要回到 ALL 集中评分，在「交付记录 → 自动回收」另行允许对应的已接入来源，再做**新的**交付。仅允许读取标题不意味着允许读取助手交付。自动回收会解析本机授权目录的日志，仅留符合规则的卡，不导入之前的历史。未支持自动回收的工具可复制单张卡手工导入，来源明确区分。
4. 评分前列表不显示自评。支持快捷分数或手填 0–100 和验收状态。幂等身份按工具、账户/来源、原会话和任务号建立；相同卡不重复，返工沿用任务号增加版本，新版不沿用旧评分。跨会话相同任务号不擅自合并。

## 覆盖范围
- 用户级规则入口：Codex、DSH、Antigravity、Claude Code、OpenCode、Cline；Hermes 仅当前已初始化实例的规则。备份原文件；路径经过链接、内容异常或无法安全合并时不覆盖。新会话/项目指令、不同 profile、工具内的设置开关均影响实际生效。
- ALL 总管：打开规则后，只给真实模型交付请求传规则；不改变本机快捷答复、审批或模型权限。合规的最终卡在本地直接保存。
- 原生设置：Claude 桌面普通 Chat 的指令是账户级，不替你改变其他设备；Grok Bot 逐 Bot，而非所有 Bot 模板；Cursor 的 User Rules、TRAE CN 的本机全局规则、OpenClaw 的特定 Agent 工作区规则均给出原生操作路径。不修改私有缓存、云账户或远程工作区。未知/尚未适配的 Agent 可复制相同规则，不能假定服从。
- 自动回收仅适配受权 Codex、DSH 的可验证本地格式，以及 ALL 总管自己的交付；归档、撤权、已遗忘、不能确认的角色/完成事件、超出读取预算的文件不作伪证明。不扫描整个磁盘。未观察到卡片不是“任务失败”。
- Codex 的账号限定日志默认跳过。本机桌面版新会话通常带账号标记；只有在界面单独确认「允许此目录所有账号的新卡」后才回收这类后续根会话卡片。这是对本机已授权目录的选择，不是按当前订阅账号过滤；不会读取登录凭据。共享目录不接受这个范围时可以单卡导入。
- 收集授权、指纹、卡片与人评存在独立本机 settlement.sqlite，不进现有 all.sqlite 云备份，不送给模型。禁用来源/采集后停止新读取；已收录卡保留。通过 ALL 的遗忘审批删除原会话时，连同其对应原生卡、旧版及评分删除。

## 证据与边界
- 2026-11-27 本机验收：类型检查通过；182 项测试中 176 通过、0 失败、6 跳过（跳过不作成功证据）。桌面快捷方式已指向安装版本 ALL-0.2.17-win-x64-d2bde3d7a5，制品 SHA-256: b7320f1747b6d02b4a31385cd82b4df000ea505eda1c121449bb34153bf77d8c。
- 类型检查和项目全量套件；专门测试：task-policy、task-settlement、settlement-collector、settlements-ui。真实 Electron、临时配置/SQLite 和合成会话，不动原聊天或替用户打分。
- 用本机官方 Codex 桌面内置 CLI 的 debug prompt-input，在隔离、无登录、仅环回配置下验证启用前、启用后和撤下后的实际提示输入。不发模型请求；这证明规则可加载，**不是**证明一切模型/会话都服从。仓库脚本：scripts/verify-codex-settlement.mjs。
- 协议依据：[DSH 指令插件](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/context/agent-instructions/README.md)、[Antigravity](https://antigravity.google/docs/learn/prompting)、[Claude Code](https://code.claude.com/docs/en/memory)、[Claude 普通 Chat](https://support.claude.com/en/articles/10185728-understanding-claude-s-personalization-features)、[Grok Bot](https://docs.x.ai/grok-bot/bots)、[OpenCode](https://opencode.ai/docs/instructions/)、[Cline](https://docs.cline.bot/customization/cline-rules)、[Hermes](https://hermes-agent.nousresearch.com/docs/guides/use-soul-with-hermes)。
