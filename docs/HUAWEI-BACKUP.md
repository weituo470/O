# ALL → 华为个人云盘：备份与取回

云盘保存的是加密快照，而不是正在使用的 SQLite 数据库。这里备份 ALL 自己的事项、笔记、进展、来源设置、会话目录和遗忘状态；**不包括** Codex、Grok Bot、DSH 的原始聊天、附件、程序或 Obsidian 笔记。恢复快照不等于在新电脑恢复这些工具的聊天，也不会自动在另一台电脑续接会话。

## Windows 入口

在本项目根目录使用 Node 24.13+。测试探针依赖仓库现有的桌面编译产物（新 checkout 先运行 `pnpm build`）。其他操作不需要启动或退出 ALL。

```powershell
# 在本次克隆的 ALL 仓库根目录运行
node scripts/huawei-drive.mjs probe
node scripts/huawei-drive.mjs backup
node scripts/huawei-drive.mjs list
```

- `probe` 专用测试库与测试密钥，仅含合成标记。它不读取真实 ALL 数据。
- `backup` 在线备份 `%APPDATA%\ALL\all.sqlite`（自定义实例遵循 `ALL_DATA_DIR`）。本地先做快照、加密、隔离还原自检，再返回版本文件和 SHA-256。不复制正在写的 SQLite/WAL，不复制整个 AppData。
- 不可变版本（文件名含时间与 UUID）保存在 `%LOCALAPPDATA%\ALL-Backup\outbox`，恢复密钥单独位于 `%LOCALAPPDATA%\ALL-Backup\keys\recovery.key`。**首次正式备份后请另存恢复密钥到独立的安全位置，例如离线加密盘；不要和云备份放在一起。** 探针的 `probe-only.key` 不能解开正式备份。若设备和唯一密钥同时丢失，云端文件无法还原。

## 怎么进云，怎样才算成功

1. **网页首验：**本人登录 [华为云空间](https://cloud.huawei.com/)，在「云盘」上传 outbox 里的**一个** `ALL-probe-…allbak`，不上传目录和密钥。确认上传完成，从网页另行下载到非同步目录。网页文件大小限制见[官方说明](https://consumer.huawei.com/cn/support/content/zh-cn16010313/)。
2. **回读原件：**用下面的 verify 命令指定刚下载的文件。它与本地原版本比对 SHA-256，再实际解密、校验数据库；探针还会检查合成记录。浏览器若把下载文件改名，第二个参数传原包名。验证后不保留临时明文。仅在云端有记录、独立下载、此次验证均成功时，才可称作端到端通过。
3. **日常走同步盘：**登录华为云空间 Windows 客户端，在「设置 → 华为云盘」启用同步文件夹。[华为官方操作说明](https://consumer.huawei.com/cn/support/content/zh-cn15758603/)。把实际存在的同步目录传给 backup，工具只将**加密包**放入其 `ALL-Backups` 子目录。它输出 `staged-not-cloud-verified` 只表示进入本地同步队列，不等于云端已收到。不要把活动数据库、整个 outbox 的上级目录或 keys 选作同步根。不要在同步目录里删除文件来“释放本地空间”，删除可能会同步到云端。

```powershell
# 替换成华为客户端显示的实际路径；不猜测默认位置
node scripts/huawei-drive.mjs backup --sync-dir '<华为同步文件夹绝对路径>'
node scripts/huawei-drive.mjs verify '<从云端下载到非同步目录的 .allbak 路径>'
node scripts/huawei-drive.mjs lookup '<保留原文件名的备份包>' '<项目或会话标题关键词>'
node scripts/huawei-drive.mjs restore '<已下载的 .allbak 路径>'
```

## 新电脑或需要取回旧资料时

把密钥从安全位置取回。只想查过去的项目或会话时，用 lookup；它查询临时还原的快照，最多返回 20 个项目的名字和进展、20 条会话的来源和标题，不导入数据或唤起原工具，查询后移除临时数据库。上面的 restore 默认从对应 keys 目录读取密钥，也可直接运行下述底层命令指定独立密钥文件。新电脑若没有旧 outbox，不能对照本地原文件做 verify，但 restore 仍可用恢复密钥验证密文并恢复。

```powershell
node scripts/cloud-backup.mjs restore --in '<备份包>' --key '<独立保管的恢复密钥>' --out '<新空目录下尚不存在的 all.sqlite>'
```

restore 不覆盖正在使用的数据库；上层入口只还原到新建的 `%LOCALAPPDATA%\ALL-Backup\restored\copy-…\all.sqlite`，适合只读取回。明文恢复副本需自行安全保管；不要把它放进同步目录。异机不要直接把旧快照设为活动工作区，旧的来源授权、工具路径及会话定位属于原机器，需要重新核对。

本工具按需运行，不创建定时任务、不自动清理历史。ALL 中后续批准的“遗忘”**不会**回改旧备份；如需缩短保留期，单独管理云端和离线历史。
