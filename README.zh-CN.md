<h1 align="center">
  <img src="assets/clipper-plus-cover.png" width="168" alt=""><br>
  Clipper Plus
</h1>
<p align="center">
  <strong>把视频里的对话变成可搜索的 Markdown 笔记。</strong><br>
  用 Whisper 在本地转录，标出谁在何时发言，再保存为文件或发送到 Obsidian。
</p>
<p align="center">
  <a href="CHANGELOG.zh-CN.md"><img src="https://img.shields.io/badge/source-0.1.4-7955D9" alt="源码版本 0.1.4"></a>
  <a href="#快速开始"><img src="https://img.shields.io/badge/engine-Windows_%2B_Chrome-58439C" alt="本地引擎适用于 Windows 和 Chrome"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-23856D" alt="MIT 许可证"></a>
</p>
<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong>
</p>
<p align="center">
  <a href="#效果演示">效果演示</a> · <a href="#plus-多了什么">Plus 多了什么？</a> · <a href="#快速开始">快速开始</a> · <a href="setup/SETUP.zh-CN.md">安装指南</a> · <a href="#常见问题">常见问题</a> · <a href="https://github.com/KkkrisHan/Clipper-Plus/issues">反馈问题</a>
</p>

## 效果演示

<p align="center">
  <a href="assets/demo-video.gif"><img src="assets/demo-video.gif" width="284" alt="下载音频、转录、区分说话人并显示可编辑 Markdown 的 16 秒录屏。"></a>
  <a href="assets/example-output.png"><img src="assets/transcript-excerpt.svg" width="464" alt="访谈节选。第 12 秒 Speaker2 询问是否首次来珀斯。第 14 秒两人同时开口，随后 Speaker3 回答曾来过。"></a>
</p>
<p align="center">
  <a href="assets/example-output.png">查看 Obsidian 笔记</a> · <a href="https://commons.wikimedia.org/wiki/File:Interview_with_Steve_Wozniak.webm">观看原访谈</a>
</p>

*原访谈长 14 分 48 秒，处理过程已加速展示。留意转录稿的 `00:00:14`，这里标出了两人同时发言。*

## Plus 多了什么？

Clipper Plus 是基于 [Obsidian Web Clipper](https://github.com/obsidianmd/obsidian-clipper) 开发的独立项目。它为网页剪藏增加了本地视频引擎，让你也能像收藏文章一样保存一段访谈。

### 本地视频转录

在没有可用字幕的视频页面打开扩展，Clipper Plus 会自动开始转录。[faster-whisper](https://github.com/SYSTRAN/faster-whisper) 在本机 CPU 上检测语种，生成词级时间戳。笔记中每段话都标有起始时间，搜到一句话后，就能回到原视频核对。无需独立显卡或云端转录 API 密钥。

### 区分说话人

处理访谈或圆桌讨论时，打开**说话人分离**（Speaker diarization），就能看出每句话是谁说的。以下用同一段虚构对话对比开关前后的效果。

```text
[00:01:02] 成功了吗？
[00:01:05] 第三次才成功。
```

```text
[00:01:02] [Speaker1] 成功了吗？
[00:01:05] [Speaker2] 第三次才成功。
```

编号只用来区分这段录音里的声音，无法确定真实姓名。`[Speaker2&Speaker3]` 表示两人同时发言。正式引用前，建议回听人名、简短回应和插话的部分。

[![Obsidian 笔记中保留了来源、属性、时间戳和说话人标签，第 14 秒标出了两人同时发言](assets/example-output.png)](assets/example-output.png)

### 保留原字幕还是用 Whisper？

| 你的需求 | 操作和结果 |
| --- | --- |
| 保留原字幕的措辞 | 选 **否，使用原字幕**。关闭说话人分离时，引擎会跳过音频下载。 |
| 替换有误的字幕 | 选 **是，转录音频**。即使已有字幕，也会用 Whisper 重新转录。 |
| 给原字幕加上说话人标签 | 开启说话人分离并保留原字幕。引擎会下载音频，把发言时段与字幕时间对齐。 |
| 字幕时间与发言时段对不上 | 按提示改用 Whisper 获取词级时间戳，或保留原字幕、跳过说话人标注。 |

<details>
<summary>查看原字幕与强制转录的选择界面</summary>

<p align="center">
  <img src="assets/subtitle-choice.png" width="350" alt="弹窗提供转录音频和使用原字幕两个选项。">
</p>

</details>

## 快速开始

完整视频处理流程推荐使用 **64 位 Windows 10 或 11 + Chrome**。如果只需要剪藏网页、高亮、模板、阅读模式和 Markdown 导出，装好扩展即可。

### 1. 获取 Clipper Plus

请为项目选择一个固定、可写的独立文件夹。引擎会从这里运行，Chrome 也会记住扩展所在的路径。

#### A. 从源码构建

安装 [Git](https://git-scm.com/downloads) 和自带 npm 的 [Node.js](https://nodejs.org/en/download)。以下命令已用 Node.js 24 验证，请在 PowerShell 中运行。

```powershell
git clone https://github.com/KkkrisHan/Clipper-Plus.git
Set-Location .\Clipper-Plus\extension
npm ci
npm run build
Set-Location ..
```

#### B. 从 Releases 下载

在 [Releases](https://github.com/KkkrisHan/Clipper-Plus/releases) 的**同一版本**下，下载包含引擎的 **Source code (zip)** 和**对应浏览器的扩展 ZIP**，分别解压。包含 `setup` 的目录就是项目根目录。使用预构建扩展无需安装 Node.js。

如果发布页还没有对应的 ZIP，请使用**方式 A**。[v0.1.3](https://github.com/KkkrisHan/Clipper-Plus/releases/tag/v0.1.3) 提供的 `dist.zip` 只适用于旧版。

**0.1.4** 构建完成后，扩展目录位于 `extension/`，压缩包位于 `extension/builds/`。

| 浏览器 | 构建目录 | 扩展 ZIP |
| --- | --- | --- |
| Chrome / Edge | `dist_chromium/` | `clipper-plus-0.1.4-chromium.zip` |
| Firefox | `dist_firefox/` | `clipper-plus-0.1.4-firefox.zip` |
| Safari | `dist_safari/` | `clipper-plus-0.1.4-safari.zip` |

### 2. 加载浏览器扩展

1. 打开 `chrome://extensions/`，开启**开发者模式**。
2. 点击**加载已解压的扩展程序**，选择 `extension/dist_chromium` 或浏览器扩展解压后直接包含 `manifest.json` 的文件夹。
3. 保留这个页面。安装引擎时需要核对 **Clipper Plus 的扩展 ID**。

<details>
<summary>Edge、Firefox 和 Safari</summary>

Edge 共用 Chromium 构建。Firefox 可用[临时加载附加组件](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/)进行测试。Safari 需要通过 [Xcode 配置宿主应用和签名](extension/xcode/README.md)。Windows 安装程序为 Chrome 注册通信组件，其他浏览器的构建产物不代表具备同等的引擎支持。

</details>

### 3. 配置本地引擎

**A. 直接运行 Setup**。在项目根目录执行以下命令。[安装全过程指南](setup/SETUP.zh-CN.md) 按顺序说明了每次检查、下载、提问和系统改动，包括确认安装前可能已安装的依赖。

```powershell
.\setup\start_engine.bat
```

核对扩展 ID，确认安装，选择模型。默认是 **Small**。需要说话人标签时，请先接受 [pyannote 模型的使用条件](https://huggingface.co/pyannote/speaker-diarization-community-1)，并准备有访问权限的 [Hugging Face 只读令牌](https://huggingface.co/settings/tokens)。也可以在 `Use speaker diarization?` 这一步选择 **No**，以后再打开。

<details>
<summary><strong>B. 先按清单检查环境</strong></summary>

- [ ] 64 位 Windows 10/11、Windows PowerShell 5.1，已在 Chrome 中加载 Clipper Plus。
- [ ] 项目目录可写，至少有 3 GiB 可用空间，较大模型需要[额外空间](#配置)，首次下载时可联网。
- [ ] Microsoft Visual C++ x64 运行库、64 位 Python 3.11–3.13、pip、venv 和 pywin32。
- [ ] PATH 中可找到 FFmpeg 和 FFprobe，另有 Deno 2.3.0 或更新版本。
- [ ] 如需区分说话人，已取得[模型访问权限](setup/SETUP.zh-CN.md#说话人模型授权)。

如果 PATH 中已有兼容的 Python，可以直接执行只读诊断。

```powershell
python .\setup\main.py --check
```

首次安装前，提示缺少项目虚拟环境属于正常情况。[查看诊断范围](setup/SETUP.zh-CN.md#只读诊断)

检查完仍需运行**方式 A**，对照[安装指南](setup/SETUP.zh-CN.md)确认以下结果。

- [ ] 项目虚拟环境、Whisper 模型和所选的说话人模型已通过验证。
- [ ] Setup 已保存配置、注册当前 Chrome 扩展 ID，并显示 `Background Engine READY`。

</details>

### 4. 验证安装

看到 `[OK] Background Engine READY` 和 `Setup is complete.` 后即可关闭终端。在 Chrome 打开一段简短的公开视频，点击 Clipper Plus。若出现字幕选择，选 **是，转录音频**。等正文出现 `## Transcript`，从操作菜单选择**保存文件...**，打开导出的 `.md` 检查结果。

## 使用方法

- **保存视频笔记**。在弹窗内校对正文和属性，选择**添加到 Obsidian**、**复制到剪贴板**或**保存文件...**。笔记会保留视频来源链接。
- **回看或重新处理**。回到原视频页面，或打开**设置 → 历史记录**。点击**重新处理**前先导出修改稿，处理成功后会覆盖已保存的正文及手动编辑。
- **剪藏文章**。在网页上打开扩展，选择模板，调整选区或高亮后保存。

## 配置

打开**设置 → 常规**，即可调整模型、说话人分离和 CPU 用量。

<p align="center">
  <img src="assets/settings.png" width="560" alt="常规设置中已开启说话人分离，批处理大小和 CPU 线程数均为 8，当前模型为 Small。">
</p>

| Whisper 模型 | 选择建议 | 首次安装检查的可用空间¹ |
| --- | --- | ---: |
| Tiny | 在较慢的 CPU 上快速预览 | 3,072 MiB |
| Base | 适合配置较低的电脑和日常短视频 | 3,072 MiB |
| **Small** | **默认模型**，初次处理访谈可从这里开始 | 3,072 MiB |
| Medium | 小模型经常漏词时可以尝试 | 4,160 MiB |
| Large-v3 | 适合内存充足、能接受更长处理时间的场景 | 5,760 MiB |

¹ 这是全新安装时 Setup 检查的最低可用空间，已包含 3 GiB（3,072 MiB）基础空间。请为下载、临时音频和其他模型留出余量。

**批处理大小**和 **CPU 线程数**默认均为 8，可选 1–32。内存吃紧时先调小批处理大小，其他应用卡顿时减少线程数。切换模型时留意 PowerShell 的下载确认提示。关闭说话人分离时，可以保留模型供下次使用，也可以移除。

## 工作原理

**扩展**读取页面和可用字幕，经 Chrome Native Messaging 将视频网址与页面信息传给本地引擎。**引擎**按需下载音频、转录并标注说话人。扩展收到正文和属性后，再导出 Markdown。

![Chrome 扩展通过原生消息传递将页面信息和可用字幕交给 Windows 引擎，结合 Whisper 转录和可选的说话人分析生成 Markdown 笔记。](assets/architecture.zh-CN.svg)

<details>
<summary>查看原字幕、转录与说话人分离的处理流程</summary>

```mermaid
flowchart TD
    Video["新视频"] -->|保留字幕| Captions["原字幕"]
    Video -->|无字幕或强制转录| Speech["Whisper 转录"]
    Captions -->|开启说话人分离| Timing["检查字幕与发言时段"]
    Captions -->|关闭说话人分离| Note["Markdown 笔记"]
    Timing -->|能对齐| Labeled["添加说话人标签"]
    Timing -->|无法对齐| Prompt["询问如何继续"]
    Prompt -->|保留原文| Note
    Prompt -->|重新转录| Aligned["用 Whisper 词级时间戳对齐"]
    Aligned --> Labeled
    Speech -->|开启说话人分离| Labeled
    Speech -->|关闭说话人分离| Note
    Labeled --> Note
```

</details>

## 隐私与数据

Whisper 转录和说话人分析都在本机运行。Setup 需要联网下载依赖与模型，处理视频时可能访问原网站获取字幕和音频。可选的 Web Clipper **Interpreter** 功能可能将内容发送到你配置的服务商。

引擎将视频历史记录保存在 `runtime/cache/completed_markdown.json`，配置保存在 `runtime/auth.json`，模型位于 `runtime/models/` 和 `runtime/diarization/`。这些文件可能包含私人信息。需要长期保存的笔记，请另行导出到项目目录之外。

## 常见问题

<details>
<summary>必须安装 Obsidian、配备独立显卡或准备 API 密钥吗？</summary>

都不需要。可以直接保存 Markdown 文件或复制正文。Whisper 在 CPU 上运行。首次下载可选的说话人模型时，可能需要 Hugging Face 令牌。[了解模型授权](setup/SETUP.zh-CN.md#说话人模型授权)

</details>

<details>
<summary>哪些视频网站可以使用？</summary>

扩展可以识别 YouTube、哔哩哔哩、Vimeo 等[网站的视频页面](extension/src/videomind/video-input.ts)。即使识别出了网址，登录要求、访问限制或缺少可下载的音轨也可能导致处理失败。

</details>

<details>
<summary>改了设置，为什么打开视频还是旧稿？</summary>

再次打开同一视频时，扩展可能直接恢复已保存的结果。要使用新模型，请先导出编辑稿，再选择**重新处理**。切换说话人分离后，弹窗也可能提示添加或去除说话人标记。

</details>

<details>
<summary>Chrome 连不上引擎，或下载一直没动静，怎么办？</summary>

核对 Chrome 加载的文件夹和扩展 ID，看看 Setup 或 PowerShell 窗口是否还在等待输入。下载失败、缺少组件和连接异常的详细处理方法见[故障排查](docs/TROUBLESHOOTING.zh-CN.md)。

</details>

<details>
<summary>如何更新？</summary>

备份笔记和设置，同步更新源码与浏览器构建，在 Chrome 中重新加载扩展，再用当前 ID 运行 Setup。[更新与修复](setup/SETUP.zh-CN.md#更新与修复)

</details>

## 卸载

**请先备份整个项目目录。** Windows 卸载程序会删除该目录，包括历史记录、模型、其他文件和 `.git`。Chrome 扩展需单独移除。使用本仓库版本时，双击 `uninstall.bat` 查看命令，再从**项目目录之外**的终端带 `--from-terminal` 参数执行。[卸载与恢复说明](setup/UNINSTALL.zh-CN.md)

## 参与贡献

欢迎[反馈问题或提出功能建议](https://github.com/KkkrisHan/Clipper-Plus/issues)。代码、测试和翻译的入口见[贡献指南](CONTRIBUTING.zh-CN.md)。

## 致谢

本项目基于 [Obsidian Web Clipper](extension/VIDEOMIND_UPSTREAM.md) 和 [Defuddle](https://github.com/kepano/defuddle)，并使用 [Whisper](https://github.com/openai/whisper)、[faster-whisper](https://github.com/SYSTRAN/faster-whisper)、[yt-dlp](https://github.com/yt-dlp/yt-dlp)、[FFmpeg](https://ffmpeg.org/)、[pyannote ONNX](https://github.com/ben91lin/pyannote-onnx-community) 和 [ONNX Runtime](https://onnxruntime.ai/)。

演示与截图中的访谈片段出自 ConversationEDU 的 [*Interview with Steve Wozniak*](https://commons.wikimedia.org/wiki/File:Interview_with_Steve_Wozniak.webm)，采用 [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/) 许可。Clipper Plus 对片段进行了自动转录，并添加时间戳和说话人标签。

## 许可证

[MIT](LICENSE) · [上游 MIT 许可证与版权声明](extension/LICENSE)
