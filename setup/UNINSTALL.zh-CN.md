# 卸载 Clipper Plus

[← 返回首页](../README.zh-CN.md) · [English and verification notes](UNINSTALL.md) · **简体中文**

> [!WARNING]
> 确认卸载会删除**整个项目目录**，包括 `.git`、未提交的改动、模型、缓存、历史记录，以及你放在该目录中的其他文件。请先将所需文件备份到目录之外。

## 卸载步骤

1. 等待处理任务结束。导出需要保留的笔记、扩展设置和模板。只想停用浏览器扩展时，在 `chrome://extensions/` 中关闭或移除 Clipper Plus 即可。
2. 如需完整卸载，请移除 Chrome 扩展，关闭使用项目文件的编辑器、终端及其他程序。
3. 双击项目根目录的 `uninstall.bat`。当前版本会显示 `[BLOCKED]` 和适用于本机路径的两条命令。这一步只显示说明。
4. 复制两条命令，关闭打开项目目录的文件资源管理器窗口。在项目目录及其子目录**之外**打开 PowerShell，运行刚才复制的命令。下面是示例，路径应以你的安装目录为准。

```powershell
Set-Location -LiteralPath $env:SystemRoot
& 'D:\Apps\Clipper Plus\uninstall.bat' --from-terminal
```

5. 仔细核对 `Project` 下方显示的完整路径。确认备份无误、确实要删除整个目录时，才在 `Continue? (Y/N)` 输入 `Y`。输入 `N` 取消。
6. 等待 `[OK] Clipper Plus successfully uninstalled`。本次运行的审计日志位于 `%TEMP%\ClipperPlus-Uninstall\`。

若安装路径含百分号，批处理文件启动前可能发生路径展开。请使用英文指南中[处理特殊路径的命令](UNINSTALL.md#launch-the-uninstaller)。

## 删除范围

| 会随本次安装清理 | 保留 |
| --- | --- |
| 项目目录、虚拟环境、项目内的下载与模型、配置、缓存及历史记录 | 系统 Python、项目外的工具、全局或用户级包、Visual C++ 运行库 |
| 能确认属于本项目的 Chrome 通信注册、登录任务和 PATH 条目 | 浏览器个人资料、旧版迁移源、项目外的 Obsidian 仓库和导出文件 |

如果检测到已删除的旧版 Clipper Plus 安装残留的 Python 注册信息，卸载程序可能要求额外确认。请先核对它显示的路径。

## 卸载中断怎么办

- **文件被占用**。先保存工作，关闭提示中列出的程序，确保所有终端都已离开项目文件夹，再选择重试。关闭程序、强制停止或重启资源管理器会分别征求确认。
- **中止或重试次数耗尽**。查阅审计日志。若其中有 `[RESUME]` 命令，请解决占用后在同一 Windows 账户下按日志原文执行。该命令只重试最后的目录删除。
- **权限或归属无法确认**。检查日志中的具体路径和原因。已经执行的清理不会自动回滚。卸载期间请勿重新运行 Setup。

更多实现细节和测试记录见[英文验证报告](UNINSTALL.md#verification)。
