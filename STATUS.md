# ALL｜研发状态

**当前桌面版本 v0.2.18。** 自动接收任务卡、跨重启去重、人类盲评与历史翻页。Windows 全量回归 205 项：199 通过，0 失败，6 跳过。跳过不算通过；单个 Agent 的规则配置也不等于已经交付了任务卡。[接入与验收](docs/qa/SETTLEMENT-0218.md)

| 版本 | 交付能力 | 验收 |
|---|---|---|
| v0.2.17–18 | 任务结算卡、授权回收、本机 MCP 和投递箱、人工评分 | [交付规则](docs/qa/SETTLEMENT-0217.md) · [自动收卡](docs/qa/SETTLEMENT-0218.md) |
| v0.2.15–16 | 反重力与 Claude 导出索引、总管跨工具查项目最近进展 | [来源](docs/qa/DESKTOP-SOURCES-0215.md) · [项目续接](docs/qa/STEWARD-0216.md) |
| v0.2.12–14 | 个人画像缺口补问、选项与自定义回答、布局和人物卡 | [补问](docs/qa/STEWARD-0212.md) · [布局](docs/qa/STEWARD-0213.md) · [人物卡](docs/qa/STEWARD-0214.md) |
| v0.2.10–11 | 模型选择、请求来源、思考强度 | [型号](docs/qa/STEWARD-0210.md) · [强度](docs/qa/STEWARD-0211.md) |
| v0.2.4–9 | 常驻总管、资料授权、记忆、跨来源历史提炼 | [面板](docs/qa/STEWARD-026.md) · [记忆](docs/qa/STEWARD-028.md) · [提炼](docs/qa/STEWARD-029.md) |
| v0.2.0–3 | 自动归线、原生会话定位、可补接来源的搜索 | [归线](docs/qa/FLOW.md) · [来源定位](docs/qa/PROVIDERS-022.md) · [搜索](docs/qa/SEARCH-023.md) |

里程碑 M0–M4 的开发验收，以及 M5 授权界面的合成预检，见 [验收条件](ACCEPTANCE.md) 和 [M5 实机验收步骤](docs/qa/M5.md)。系统受理启动请求不等于已打开指定会话，已排队也不等于已入账。真实账户、历史进度、设备会话数和实机截图不作为共享研发档案。

## 下一轮交付

每次更新记录版本与范围、实际执行命令、通过/失败/跳过、可复验依据与仍待验证的边界；明确区分合成回归和经过用户授权的实机验证。Windows 的标准交付流程见 [本机安装](docs/qa/INSTALL-WIN.md)。
