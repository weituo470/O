# Windows 续接 0.2.1

旧版只启动 Windows Terminal，并把 wt 进程的 spawn 事件作为“已请求”回执。没有打开桌面聊天的路径，也没有等目标终端内的命令启动。不能仅凭截图断言旧窗口一定被系统隐藏。

- **桌面：**默认本地根的有效 Codex UUID → 官方 `codex://threads/<id>`，WinRT 定向包族 `OpenAI.Codex_2p2nqsd0c76g0`，不执行来源提供的 URL，不走自定义协议处理器。用户点击失败或受理但没有看见时，才由用户另选终端或复制。观察前台只检查官方程序路径，不读取聊天标题或内容，不强制夺取焦点。
- **终端：**原根 + 原 cwd + 精确 UUID；新建可见 WT 窗口，受控启动器回传子程序创建、PID、ID、cwd 的临时回执。wt 启动本身不构成成功，失败有界。命令已启动也不等于原对话已加载。
- **合成验收：**Electron 界面覆盖桌面成功和拒绝、没有隐式二次启动、显式终端参数不变、窄屏两个后备入口可点。真实 Windows Terminal 正反两例验证窗口可见、真实 TTY、工作目录、环境与参数；不存在的程序返回失败。所用目标为自闭测试命令，未向模型发消息。
- **证据边界：**系统接收指定聊天的 URI 不等于原聊天已显示。要验证到达，需在授权的测试会话里独立确认同一个 ID。
- **公开依据：**[OpenAI 桌面深链](https://learn.chatgpt.com/docs/app/commands#deep-links)、[Windows 应用](https://learn.chatgpt.com/docs/windows/windows-app)；本机 OpenAI.Codex MSIX 26.1117.4957.0 的清单注册了 `codex`，桌面处理程序不同于 CLI。

开发入口：`tests/desktop-link.test.mjs`、`tests/flow-ui.test.mjs`、`tests/wt-live.test.mjs`（显式 `ALL_TEST_WT_LIVE=1`）；不自动运行针对实际聊天的人工探针或复制用户剪贴板。

交付 2026-11-24：类型检查退出 0；最终 `ALL_QA_HOTKEY_MODE=noninteractive` + `ALL_TEST_WT_LIVE=1` 发布回归 30 通过 / 0 失败 / 1 跳过（不向正在使用的共享桌面注入全局物理快捷键）。前一轮实键唤起超时；另外发现测试启动参数 SW_HIDE 隐藏了本应可见的测试窗，修复测试启动参数，实际 HWND 的显示→Esc 隐藏、注册、重启和离线包仍实测。没有把物理唤起标作本次通过。安装版本 `ALL-0.2.1-win-x64-ed1d8407d4`，ZIP SHA-256 `d5f78acdb588433f1968d332f4f962f92dc7b2977a947ba1cbb5d21f2ca23a84`，已回读桌面快捷方式并核对安装目录启动模块与 renderer 和验收包一致。未强退用户正在使用的旧版本。
