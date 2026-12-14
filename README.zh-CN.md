<p align="right">
  <a href="README.md"><img src="https://img.shields.io/badge/Language-English-7048E8?style=for-the-badge" alt="Read the English README"></a>
</p>

<p align="center">
  <img src="assets/clipper-plus-cover.png" width="440" alt="Clipper Plus 紫色图标：文档、回形针和视频">
</p>

<h1 align="center">Clipper Plus</h1>
<p align="center"><strong>剪藏网页，把视频语音变成可编辑的 Markdown。</strong></p>
<p align="center">
  <img src="https://img.shields.io/badge/Chrome%20%26%20Edge-Manifest%20V3-7048E8?style=flat-square" alt="Chrome 和 Edge Manifest V3">
  <img src="https://img.shields.io/badge/本地引擎-Windows%2010%2F11-7048E8?style=flat-square" alt="Windows 10 和 11 本地引擎">
  <a href="LICENSE"><img src="https://img.shields.io/badge/许可证-MIT-7048E8?style=flat-square" alt="MIT 许可证"></a>
</p>
<p align="center">
  <a href="#功能">功能</a> · <a href="#开始使用">开始使用</a> · <a href="#工作原理">工作原理</a> · <a href="#开发">开发</a>
</p>

---

## Clipper Plus 是什么？

Clipper Plus 基于 [Obsidian Web Clipper](https://github.com/obsidianmd/obsidian-clipper)，增加了对无字幕视频的剪藏功能。原有剪藏器负责普通网页、模板、阅读模式、高亮，以及保存到 Obsidian 或下载 Markdown。在视频页上，扩展可以使用从网页提取到的字幕文本，当视频无字幕时，独立的 Windows 引擎将自动用 faster-whisper 转写音频。

Chrome 和 Edge 共用同一个 Chromium 扩展包。本地视频转写需要配套的 Windows 引擎，普通网页剪藏无需安装引擎。

<table>
  <tr>
    <td valign="middle"><strong>剪藏无字幕视频：</strong></td>
    <td><img src="assets/demo-video.gif" width="500" alt="Clipper Plus 将视频语音转录为带时间戳的 Markdown 并手动修正文本的演示"></td>
  </tr>
</table>

从视频到可编辑的 Markdown：将视频语音转录为带时间戳的 Markdown，检查生成的文本、手动修正识别错误，再保存到 Obsidian。

*演示视频来源：[WikiLearn – Identifying potential partners](https://commons.wikimedia.org/wiki/File:WikiLearn_-_Partnership_Building_-_human_graded_-_2.6_-_Identifying_potential_partners.webm)，作者 Asaf (WMF)，采用 [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) 许可协议。此 GIF 合并了经过画面裁剪的转录与编辑操作录屏，其中转录片段压缩了时长；GIF 同样按 CC BY-SA 4.0 许可分享。*

## 功能

| 功能 | 说明 |
| --- | --- |
| 网页剪藏 | 提取正文与元数据、应用模板，再保存到 Obsidian、复制或下载 Markdown。 |
| 视频字幕 | 网页已有字幕文本时直接使用，也可选择强制转写音频。 |
| 本地转写 | 当视频无字幕时，用 yt-dlp 下载音频、FFmpeg 转换，并在本机运行 faster-whisper。 |
| 可编辑的 Markdown | 生成含视频元数据和时间戳字幕的笔记，并在剪藏器中编辑。 |
| 历史记录 | 从本地缓存重新打开已完成的转写，在设置页搜索和管理记录。 |
| 阅读工具 | 保留上游的阅读模式、高亮、模板及可选的 Interpreter 功能。 |


## 开始使用

### 环境要求

- Windows 10 或 11，以及 Google Chrome 或 Microsoft Edge。
- 至少 3 GiB 可用磁盘空间，供 Setup 检查和安装。
- Windows 自带的 PowerShell 5.1。

### 从 Release 安装

1. Chrome 和 Edge 用户都从[最新 Release](https://github.com/callmepingping/Clipper-Plus/releases/latest) 下载 **clipper-plus-0.1.4-chromium.zip**，解压到一个固定目录。
2. 在 Chrome 中打开 `chrome://extensions/`，或在 Edge 中打开 `edge://extensions/`。启用**开发者模式**，点击**加载已解压的扩展程序**，选择解压后直接包含 `manifest.json` 的文件夹。复制浏览器显示的 32 位扩展 ID。
3. 如需本地转写，从同一 Release 页面下载 **Source code (zip)**，解压到一个固定目录。在源码目录中，Chrome 用户运行 `setup/start_engine.bat`，Edge 用户运行 `setup/start_engine.bat --extension-id 当前扩展ID`。Setup 会自动检测 Chrome 中加载的扩展，并准备缺失的 Python、FFmpeg、FFprobe 和 pywin32。

如果移动扩展后 ID 发生变化，请使用新的 ID 重新运行 `setup/start_engine.bat --extension-id 当前扩展ID`。

### 在 Windows 上卸载

等待任务结束，关闭浏览器并备份需要保留的文件。请在工作目录位于项目目录之外的终端中运行 `uninstall.bat --from-terminal`。双击批处理文件可查看适用于当前安装位置的命令。核对显示的路径后输入 **Y**。卸载会永久删除**整个目录**，包括 `.git`、本地修改、历史记录、模型和目录中的其他文件。如果检测到已删除的旧副本留下的 Python 安装记录，卸载程序会在核实归属后单独请求确认。[Windows 卸载指南](setup/UNINSTALL.md)

卸载程序使用 Windows PowerShell 5.1 和系统自带的 .NET Framework，保留浏览器配置、目录外的笔记、系统运行库和用户级 Python 包。请在浏览器中单独移除扩展。PATH 更新后请重新打开终端。

审计日志保存在 `%TEMP%\ClipperPlus-Uninstall\`。如果无法验证 Windows 集成项，请按日志提示处理后用同一账户重试。遇到权限错误时，可用该账户的管理员终端重试。如果最后一步仍有文件被占用，请关闭占用程序，再运行日志中指定的临时清理脚本。

## 工作原理

```text
网页 ──> 浏览器扩展 ──> 网页正文 / 已有字幕
                  │
                  └──> Native Messaging Host
                               │
                               └──> Windows 后台引擎
                                      ├── yt-dlp + FFmpeg：音频下载
                                      ├── faster-whisper：语音识别
                                      └── 本地 Markdown 缓存与历史记录
```

Native Messaging Host 通过当前用户的 Windows 命名管道，把短请求交给独立后台引擎。关闭弹窗或浏览器不会停止正在运行的引擎任务。任务进度只在引擎运行期间保留。已完成的 Markdown 和历史记录存放在本地 `runtime/` 目录。Setup 会创建该目录。

### 数据与当前限制

- 语音识别在用户本机运行。yt-dlp 仍需连接视频来源获取音频；首次使用模型时可能下载模型文件。
- 视频转写流程不会把内容发送给云端摘要服务。上游可选的 Interpreter 有独立的模型提供商设置。
- 后台引擎一次只处理一个转写任务。引擎或 Windows 退出后，不会自动续接未完成的任务。
- 视频页识别规则与 yt-dlp 的支持情况共同决定哪些网站可用。私有、受限或受 DRM 保护的内容不保证可以处理。
- 本地转写引擎支持 Windows。其他平台的浏览器构建不包含这套 Windows 引擎能力。

## 开发

| 路径 | 用途 |
| --- | --- |
| `extension/src/` | 浏览器扩展界面与上游剪藏功能 |
| `extension/src/videomind/` | 视频弹窗、通信协议、历史记录与渲染 |
| `setup/` | 交互式安装与 Windows Host 注册 |
| `setup/engine/videomind/` | 后台引擎、转写、进程通信与缓存 |
| `runtime/` | Setup 创建的本地用户数据，已从 Git 排除 |

```powershell
cd extension
npm ci
npm run typecheck
npm run test:videomind
npm run build
```

`npm run build` 会构建全部三个目标，也可以用下表中的命令单独构建。路径均相对于 `extension/`。

| 浏览器 | 构建命令 | 清单源文件 | 输出目录 | 监听命令 |
| --- | --- | --- | --- | --- |
| Chrome 和 Edge | `npm run build:chromium` | `src/manifest.chromium.json` | `dist_chromium/` | `npm run dev:chromium` |
| Firefox | `npm run build:firefox` | `src/manifest.firefox.json` | `dist_firefox/` | `npm run dev:firefox` |
| Safari | `npm run build:safari` | `src/manifest.safari.json` | `dist_safari/` | `npm run dev:safari` |

每个输出目录的根目录都包含 `manifest.json`，发布包保存在 `builds/clipper-plus-<版本号>-<目标名>.zip`。监听模式输出到 `dev_<目标名>/`，`npm run dev` 默认监听 Chromium。Chrome 和 Edge 都可加载 `dist_chromium/`。Chromium 是构建目标名，不代表已测试所有基于 Chromium 的浏览器。

Setup 环境准备好后，可用 Python 标准库的 `unittest` 运行测试：

```powershell
cd setup
.\.build\venv\Scripts\python.exe -m unittest discover -s tests -p "test_*.py" -q
```

欢迎通过 [GitHub Issues](https://github.com/callmepingping/Clipper-Plus/issues) 反馈问题或参与改进。

## 来源与许可证

Clipper Plus 基于 [Obsidian Web Clipper](https://github.com/obsidianmd/obsidian-clipper)。上游来源和版本见[来源说明](extension/VIDEOMIND_UPSTREAM.md)，上游 MIT 许可证见 [extension/LICENSE](extension/LICENSE)。Clipper Plus 自有代码采用 [MIT 许可证](LICENSE)。
