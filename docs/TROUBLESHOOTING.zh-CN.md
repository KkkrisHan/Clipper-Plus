# Clipper Plus 故障排查

[← 返回首页](../README.zh-CN.md) · [安装指南](../setup/SETUP.zh-CN.md) · [English](TROUBLESHOOTING.md) · **简体中文**

先找弹窗或终端里的第一条报错。末尾的 `Setup failed with exit code 1` 仅表示运行中止。修复安装或重新处理视频前，请将编辑稿导出到项目目录之外。

## 还没选模型，安装就停了

在包含 `setup` 和 `extension` 的项目根目录运行 `.\setup\start_engine.bat` 进行安装或修复。如果已有可用的 64 位 Python 3.11–3.13，可以直接执行[只读诊断](../setup/SETUP.zh-CN.md#只读诊断)，而不要通过默认安装启动器传入 `--check`：

```powershell
python .\setup\main.py --check
```

若 PATH 上没有兼容 Python，但项目虚拟环境已存在且可用，可改用：

```powershell
.\setup\.build\venv\Scripts\python.exe .\setup\main.py --check
```

| 现象 | 排查方法 |
| --- | --- |
| `npm ci` 找不到 `package-lock.json` | 切换到 `extension/` 目录，使用 Node.js 24 及其自带的 npm。已经下载配套的预构建扩展时可以跳过 npm。 |
| Chrome 或 Edge 无法加载扩展 | 选择解压后直接包含 `manifest.json` 的文件夹。不要选择项目根目录或 `extension/src/`。 |
| Visual C++ 安装中断 | 检查微软安装程序的授权窗口，以及 Windows 是否需要重启。确认 x64 运行库可用后重新运行 Setup。 |
| 显示已安装 Python，但验证失败 | 查看 Setup 打印的解释器路径，确认是带 pip 和 venv 的 64 位 Python 3.11–3.13。用户账户下残留的旧版安装记录可能需要通过 **Windows 设置 → 应用 → 已安装的应用**修复。先核对要修复的是哪一份。 |
| 缺少 FFmpeg 或 FFprobe | 重新打开 PowerShell，分别运行 `ffmpeg -version` 和 `ffprobe -version`。Setup 可以安装这两项。如果提示目录不完整，先检查并备份该副本，再考虑替换。 |
| `ACTIVE_TASK` 或 `ENGINE_STOP_FAILED` | 等视频和模型任务结束，关闭浏览器。若旧引擎持续占用，按终端提示注销并重新登录 Windows，在打开浏览器之前重新运行 Setup。 |

## 连接引擎

1. 在 `chrome://extensions/` 或 `edge://extensions/` 检查当前个人资料，重新加载 Clipper Plus，再打开视频页面。记下当前扩展 ID。
2. 若出现 `NATIVE_HOST_NOT_REGISTERED`、`NATIVE_HOST_FAILED_TO_START` 或 ID 不匹配，重新运行[对应浏览器的安装命令](../setup/SETUP.zh-CN.md#扩展-id)，确认加载的扩展 ID。自动检测仅扫描 Chrome；Native Host 一次只授权一个配置中的 ID。移动项目后也可用此方式修复通信程序的路径。
3. 使用 Edge 或检测到的是另一份 Chrome 个人资料时，请手动指定当前扩展 ID。下列命令会启动**安装或修复**流程。

```powershell
$extensionId = Read-Host 'Paste the Clipper Plus extension ID'
.\setup\start_engine.bat --extension-id $extensionId
```

4. 若出现 `PROTOCOL_VERSION_MISMATCH`，请[同步更新扩展与引擎](../setup/SETUP.zh-CN.md#更新与修复)，使两者版本一致。
5. 若出现 `ENGINE_NOT_READY` 或 `IPC_CONNECTION_FAILED`，先等安装完成，再查看 `runtime/logs/transcription.log` 中的引擎启动与处理错误。启动早期就失败时，日志可能还没创建。

## 模型下载

- **Whisper** 会优先检查本地缓存。在设置里切换模型时，留意是否另有 PowerShell 窗口正在等待确认。遇到 `WHISPER_DOWNLOAD_FAILED` 时检查能否访问 Hugging Face，以及项目所在磁盘的可用空间。遇到 `WHISPER_MODEL_FAILED` 时尝试较小的模型并检查内存。
- **说话人分离**可能正在等待输入隐藏令牌。遇到 HTTP 401 或 403 时，请确认当前账户已接受[模型使用条件](https://huggingface.co/pyannote/speaker-diarization-community-1)，且令牌有权读取该模型。[查看授权步骤](../setup/SETUP.zh-CN.md#说话人模型授权)
- **Deno 和 yt-dlp** 需要在本机正常运行。如果出现 `DENO_INSTALL_FAILED` 或 `YTDLP_RUNTIME_INVALID`，检查能否访问 GitHub Releases，重新运行 Setup，等待依赖版本号出现。

## 视频处理结果不符合预期

| 现象 | 建议 |
| --- | --- |
| 没有出现字幕选择 | 打开旧视频时可能直接恢复已保存的结果。新视频确认没有字幕时自动转录；读取失败或字幕状态未知时，弹窗会询问重试或转录。已有活动任务也可能直接恢复。可以换一个从未处理过的视频测试。 |
| 有字幕仍然下载音频 | 判断谁在何时发言需要听取音频。只需字幕文本时，关闭说话人分离并选择**否，使用原字幕**。 |
| 原字幕无法对齐 | 字幕可能缺少结束时间，或一条字幕跨越多人的发言。可以选择 Whisper 获取词级时间戳，也可以保留原文并跳过标注。 |
| 说话人编号不符合预期或出现 `[unknown]` | 回听对应时间附近的声音。多人重叠、简短回应或发言时段检测不连续，都可能导致归属不确定。 |
| 编辑后无法去除说话人标记 | 引擎会检查能否可靠定位自动添加的标签。若检查失败，请先导出编辑稿，再手动调整。 |
| 仅在某个网站下载失败 | 尝试一段你有权使用的简短公开视频。登录要求、音频格式和访问频率限制都可能影响下载。遇到限流时请稍后再试。 |
| 处理中关闭了弹窗 | 回到同一个视频，重新打开扩展，尝试接回执行中的任务或读取已完成的结果。 |

## 历史记录与卸载

**缓存已满**。若出现 `MARKDOWN_STORE_FULL`，请先导出重要笔记，再从**设置 → 历史记录**中腾出空间。删除历史条目时，是否删除对应缓存需单独确认。已下载的文件会保留。

**已有缓存超过 128 MiB**。仅在出现 `MARKDOWN_STORE_OVERSIZED` 时使用下列命令。先等待所有任务结束，将 `runtime/cache/` 备份到项目目录之外。此命令会归档超限文件，之后从新的历史记录开始，旧条目不会自动合并回来。

```powershell
.\setup\start_engine.bat --archive-oversized-cache
```

**卸载受阻**。以所装版本的卸载说明为准。当前仓库版本要求从项目目录之外运行屏幕上给出的命令。关闭占用文件的程序，检查 `%TEMP%\ClipperPlus-Uninstall\` 下的审计日志和可能出现的 `[RESUME]` 命令。[卸载](../README.zh-CN.md#卸载)

## 反馈问题

[提交 Issue](https://github.com/KkkrisHan/Clipper-Plus/issues) 时，请附上浏览器、Windows、项目版本、出错步骤、第一条错误代码，以及可公开的示例。请隐去私人路径、仓库名称、非公开网址和令牌，只附相关的几行日志。
