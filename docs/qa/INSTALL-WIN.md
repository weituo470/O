# 本机发布准备｜Windows

流程：`pnpm release:win:local` 执行 `pnpm qa:all` 后安装；也可对已通过验收的本地 ZIP 只运行 `pnpm install:win`（PowerShell 7）。脚本只接受本项目发布目录的清单和 ZIP，校验哈希，在独立版本目录解包并核验后再更新桌面入口；不覆盖非本脚本管理的同名快捷方式。解包采用 [.NET ZIP 库](https://learn.microsoft.com/dotnet/api/System.IO.Compression.ZipFileExtensions.ExtractToFile)。不设置开机自启、不读取会话目录、不操作用户数据库。
