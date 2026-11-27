# v0.2.3｜在手边补接来源并重搜

问题：DSH 侧栏有标题，但 ALL 手边搜索为零。只刷新已启用的 Codex 不会扫描 DSH。定位扩展与搜索权限无关。

- 合成回归：真实 Electron 界面、preload、IPC、索引与 SQLite。初态只接入 Codex，搜索 `atomic` 无结果；展示 DSH 目录及只读范围，未授权不读日志。点击「接入 DSH 并搜索」一次，无选择器、不切页，原搜索下出现 DSH 会话。另测路径不可从 renderer 指定、目录联接替换被拒、令牌不可重放。
- 来源发现只检查受支持工具的本机默认根及固定标志目录，不枚举、上传或保存聊天正文；非默认安装仍可使用手动选择。

发布：`pnpm typecheck`、`pnpm release:win:local` 退出 0。修正隔离 Windows profile 缺少 Electron appData KnownFolder 的启动问题后，完整 64 项 62 通过、0 失败、2 个可选界面验收跳过。发布编号 ALL-0.2.3-win-x64-1f14a8adeb，SHA-256：`7dbcecf20c6d66c7485575e153887b1e2784cb84bcc6397bab4a0c8a7fe0b50e`。
