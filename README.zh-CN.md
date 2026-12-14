<p align="right">
  <a href="README.md"><img src="https://img.shields.io/badge/Language-English-7048E8?style=for-the-badge" alt="Read the English README"></a>
</p>

<p align="center">
  <img src="assets/clipper-plus-cover.png" width="440" alt="Clipper Plus 标志：紫色背景上的文档、回形针与视频图标">
</p>

<h1 align="center">Clipper Plus</h1>

<p align="center">
  <strong>剪藏网页，把对话变成可搜索的 Markdown 笔记。</strong>
</p>
<p align="center">
  将文章与视频转录稿保存为可编辑的 Markdown。使用本地 Whisper 转录和可选的说话人标注，再导出文件或发送到 Obsidian。
</p>

<p align="center">
  <a href="CHANGELOG.zh-CN.md"><img src="https://img.shields.io/badge/Version-0.1.4-7048E8?style=flat-square" alt="版本 0.1.4"></a>
  <a href="#2-加载浏览器扩展"><img src="https://img.shields.io/badge/Chrome%20%26%20Edge-Manifest%20V3-7048E8?style=flat-square" alt="Chrome 和 Edge：Manifest V3"></a>
  <a href="#2-加载浏览器扩展"><img src="https://img.shields.io/badge/Firefox%20%26%20Safari-Builds-7048E8?style=flat-square" alt="Firefox 和 Safari 构建目标"></a>
  <a href="#3-配置本地引擎"><img src="https://img.shields.io/badge/Local%20engine-Windows%2010%2F11-7048E8?style=flat-square" alt="本地引擎：Windows 10/11"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-7048E8?style=flat-square" alt="MIT 许可证"></a>
</p>

<p align="center">
  <a href="#plus-多了什么">Plus 多了什么</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#工作原理">工作原理</a> ·
  <a href="#常见问题">常见问题</a>
</p>

<br>

## Plus 多了什么？

Clipper Plus 基于 [Obsidian Web Clipper](https://github.com/obsidianmd/obsidian-clipper) 开发。保留原版的网页正文与元数据提取、模板、高亮、阅读模式和可选的 Interpreter，并增加可编辑的视频转录流程；有时间信息时，还能生成带时间戳的笔记。

### 效果演示

<table>
  <tr>
    <td width="48%" align="center" valign="middle">
      <a href="assets/demo-video.gif"><img src="assets/demo-video.gif" width="384" alt="Clipper Plus 下载访谈音频、转录、区分说话人，最后打开可编辑的笔记。"></a>
    </td>
    <td width="52%" valign="middle">
      <p><strong>Steve Wozniak 访谈</strong></p>
      <p>在 00:00:14，模型检测到重叠发言。打开<a href="assets/example-output.png">转录笔记</a>，能看到同一行里的两个说话人标签。</p>
      <p><a href="https://commons.wikimedia.org/wiki/File:Interview_with_Steve_Wozniak.webm">原片</a>长 14 分 48 秒。<br>演示长 16 秒，处理过程已加速。</p>
    </td>
  </tr>
</table>

### 本地视频转录

视频没有可用字幕时，[faster-whisper](https://github.com/SYSTRAN/faster-whisper) 会自动检测语言，用本机 CPU 转录音频。Whisper 生成词级时间戳，引擎再将文字整理成带时间戳的段落，方便回到原视频核对引用。

即使视频已有字幕，也可以重新转录。两种情况都无需独立显卡或云端转录密钥。

### 区分说话人

打开「说话人分离」后，即使访谈中有人接话或插话，也能按标签跟上对话。`Speaker2` 这样的编号只用于区分本次录音中的声音，无法确定真实姓名。

[![Obsidian 笔记中保留了视频来源和时间戳，00:00:14 处标出了同时说话的两人。](assets/example-output.png)](assets/example-output.png)

<details>
<summary>对比同一段对话开启和关闭说话人标签的效果</summary>

关闭标签

```text
[00:01:02] 成功了吗？
[00:01:05] 第三次才成功。
```

开启标签

```text
[00:01:02] [Speaker1] 成功了吗？
[00:01:05] [Speaker2] 第三次才成功。
```

以上是格式示例。`[Speaker2&Speaker3]` 表示模型将该段语音归为重叠发言。引用前建议回听原声，尤其是简短回应和插话。

</details>

### 保留原字幕还是用 Whisper？

新视频剪藏时，如果扩展提取到可用字幕文本，就会提供两个选项。已有剪藏结果则可能直接恢复。

- **否，使用原字幕**　保留字幕原文，除非你之后同意使用 Whisper 解决说话人对齐问题。关闭说话人分离时，引擎会跳过音频下载；缺少时间信息的字幕可能不带时间戳。
- **是，转录音频**　使用 Whisper 重新转录。原字幕漏字或人名有误时，可以试试这个选项。

<details>
<summary>查看字幕选择界面</summary>

<p align="center">
  <img src="assets/subtitle-choice.png" width="350" alt="扩展弹窗提供转录音频和使用原字幕两个选项。">
</p>

</details>

<br>

---

## 快速开始

扩展提供三个构建目标：**Chromium（Chrome / Edge）、Firefox 和 Safari**。普通网页剪藏无需本地引擎；可以构建并不代表所有浏览器的运行行为完全一致。

如需完整的视频处理功能，请使用 **64 位 Windows 10 或 11 和 Chrome**。在 Edge 能回退查找 Chrome 通信程序注册项的情况下，也可显式传入 Edge 扩展 ID，但请在自己的设备上验证连接。0.1.4 没有为 Firefox 或 Safari 提供受支持的本地引擎注册流程。第 3、4 步仅适用于 Windows 引擎。

### 1. 获取 Clipper Plus

选一种方式获取文件，将项目放在固定、可写的独立文件夹中。

#### A. 从源码构建

安装 [Git](https://git-scm.com/downloads) 和带 npm 的 [Node.js](https://nodejs.org/en/download)，在 PowerShell 运行以下命令。建议使用 Node.js 24 作为构建环境。macOS 或 Linux 用户可使用对应的 `cd` 命令，但本地引擎仍须在 Windows 上运行。

```powershell
git clone https://github.com/KkkrisHan/Clipper-Plus.git
Set-Location .\Clipper-Plus\extension
npm ci
npm run build
Set-Location ..
```

#### B. 从 Releases 下载

在 [Releases](https://github.com/KkkrisHan/Clipper-Plus/releases) 下载对应浏览器的扩展压缩包。如需 Windows 引擎，再下载同一版本的 **Source code (zip)**。将源码和扩展分别解压到固定文件夹；包含 `setup` 和 `extension` 的源码文件夹就是项目根目录。使用预构建扩展无需安装 Node.js。

<details>
<summary>应该下载哪个扩展压缩包？</summary>

构建 0.1.4 时，`extension/builds/` 下会生成以下文件。

| 浏览器 | 扩展压缩包 |
| --- | --- |
| Chrome 和 Edge | `clipper-plus-0.1.4-chromium.zip` |
| Safari | `clipper-plus-0.1.4-safari.zip` |
| Firefox | `clipper-plus-0.1.4-firefox.zip` |

如果发布页没有配套的压缩包，请从源码构建。[v0.1.3](https://github.com/KkkrisHan/Clipper-Plus/releases/tag/v0.1.3) 的 `dist.zip` 仅适用于该旧版本。

</details>

### 2. 加载浏览器扩展

从源码构建时，在 `extension/` 下找到对应目录。下载压缩包时，找到解压后直接包含 `manifest.json` 的文件夹。

| 浏览器 | 加载方式 |
| --- | --- |
| Chrome | 打开 `chrome://extensions/`，启用开发者模式。选择「加载已解压的扩展程序」，打开 `dist_chromium`。 |
| Edge | 打开 `edge://extensions/`，启用开发人员模式。选择「[加载解压缩的扩展](https://learn.microsoft.com/en-us/microsoft-edge/extensions/getting-started/extension-sideloading)」，打开 `dist_chromium`。 |
| Safari | 在 macOS 上打开「设置 → 开发者 → [添加临时扩展](https://developer.apple.com/documentation/safariservices/running-your-safari-web-extension)」，选择 `dist_safari`。 |
| Firefox | 打开 `about:debugging`，选择「此 Firefox → [临时载入附加组件](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/)」，选中 `dist_firefox` 中的 `manifest.json`。 |

Firefox 重启后会移除临时扩展。Safari 的临时扩展选项需要兼容的 Safari 版本，不能作为永久安装方式。Apple 平台的应用打包和签名见 [Xcode 说明](extension/xcode/README.md)。

### 3. 配置本地引擎

#### A. 直接运行 Setup

在项目根目录打开 PowerShell。[安装指南](setup/SETUP.zh-CN.md) 按顺序说明每次检查、下载和提问。在询问是否确认安装之前，启动脚本就可能安装依赖。

使用 Edge 时，请先[指定 Edge 扩展 ID](setup/SETUP.zh-CN.md#扩展-id)。使用 Chrome 时，直接运行以下命令即可自动检测。

```powershell
.\setup\start_engine.bat
```

1. 核对扩展 ID，确认安装。
2. 选择 Whisper 模型，默认是 Small。
3. 如需区分说话人，先[准备模型授权](setup/SETUP.zh-CN.md#说话人模型授权)，再在 `Use speaker diarization?` 处选择 Yes。也可以稍后启用。

<details>
<summary>B. 手动准备依赖（进阶）</summary>

- [ ] 64 位 Windows 10 或 11、Windows PowerShell 5.1，已加载扩展。
- [ ] 项目目录可写，至少有 3 GiB 可用空间，较大模型需要[额外空间](#配置)，首次下载时可联网。
- [ ] Microsoft Visual C++ x64 运行库、64 位 Python 3.11–3.13、pip、venv 和 pywin32。
- [ ] PATH 中的 FFmpeg 和 FFprobe。Deno 2.3.0 或更新版本可自行准备，也可由 Setup 下载。
- [ ] 如需区分说话人，已取得[模型访问权限](setup/SETUP.zh-CN.md#说话人模型授权)。

如果 PATH 中已有兼容的 Python，可以直接执行[只读诊断](setup/SETUP.zh-CN.md#只读诊断)。

```powershell
python .\setup\main.py --check
```

首次安装前，提示缺少项目虚拟环境属于正常情况。手动安装清单中的依赖后，可以运行常规启动脚本（推荐），也可以从项目根目录使用已准备好的 Python 直接进入安装流程：

```powershell
python .\setup\main.py --install
```

Edge 用户需追加 `--extension-id` 和当前扩展 ID。直接调用 Python 会跳过 bootstrap 的检查与自动安装系统依赖，但仍会运行交互式 Setup，准备项目环境和模型、注册通信程序并启动引擎。这不是完全手动安装引擎。

</details>

### 4. 验证安装

看到 `[OK] Background Engine READY` 和 `Setup is complete.` 后即可关闭终端。

1. 打开一段简短的公开视频，点击 Clipper Plus。
2. 如果出现字幕选择，点击「是，转录音频」，等待正文中出现 Transcript。
3. 选择「保存文件...」，打开 Markdown 文件，检查时间戳，以及启用后实际成功生成的说话人标签。

<br>

---

## 使用方法

**保存视频笔记**<br>
在弹窗里校对正文、标题和来源，选择「添加到 Obsidian」「复制到剪贴板」或「保存文件...」。

**回看视频**<br>
回到原视频页面，或打开「设置 → 历史记录」。请先导出手动修改的内容，再点「重新处理」。重新处理可能替换正文和属性。检测到编辑冲突时，引擎会拒绝替换结果，失败或取消时则保留之前的缓存结果。为已有的无标签笔记添加说话人标注属于另一种操作，会保留原有属性。请提前导出需要保留的内容。

**剪藏文章**<br>
在网页上打开扩展，选择模板，调整选区或高亮后保存。

## 配置

打开「设置 → 常规」，调整 Whisper 模型、说话人分离开关和 CPU 用量。

<p align="center">
  <img src="assets/settings.png" width="560" alt="常规设置中已开启说话人分离，批处理大小和 CPU 线程数均为 8，当前模型为 Small。">
</p>

### 选择 Whisper 模型

| 模型 | 适用场景 | 安装所需可用空间 |
| --- | --- | ---: |
| Tiny | 在较慢的 CPU 上快速预览 | 3,072 MiB |
| Base | 在配置较低的电脑上处理短视频 | 3,072 MiB |
| Small（默认） | 初次转录访谈 | 3,072 MiB |
| Medium | 较小的模型经常漏词 | 4,160 MiB |
| Large-v3 | 内存充足，能接受较长的处理时间 | 5,760 MiB |

表中是全新安装时检查的最低可用空间，已包含 3 GiB 基础空间。请为临时音频和其他模型留出余量。

<details>
<summary>调整资源用量或切换模型</summary>

- 批处理大小和 CPU 线程数默认均为 8，可选范围为 1–32。
- 内存吃紧时先调小批处理大小。其他应用卡顿时可以减少线程数。
- 切换到尚未下载的模型时，留意 PowerShell 的下载确认提示。关闭说话人分离时，可以保留模型供下次使用，也可以移除相关可选组件；共享依赖会保留。

</details>

<br>

---

## 工作原理

浏览器先提取网页内容和可用字幕，再向 `com.videomind.host` 发送短时 Native Messaging 请求。在 Windows 上，通信程序通过当前用户的命名管道转发处理请求；部分配置和迁移请求可直接处理，无需启动引擎。引擎是独立进程；关闭弹窗或浏览器不会停止已经运行的引擎任务。

下图展示**开启说话人分离时**的两条处理路径。yt-dlp 优先下载音频格式，不可用时下载含音轨的媒体，再由 PyAV 检查音轨。FFmpeg 和 FFprobe 是运行依赖；下载的媒体是处理过程中的临时文件，并非视频下载或导出功能。即使保留原字幕，声音分析也需要音频。

[![检测到原字幕后可选择是否强制转录。选择强制转录或没有字幕时，先用 faster-whisper 转录，再区分说话人。保留原字幕时，先区分说话人，再检查时间轴，必要时经用户同意后改用 faster-whisper。可对齐的路径生成带相应标签的 Markdown；拒绝重新转录时保留原字幕，不添加标签。](assets/architecture.zh-CN.svg)](assets/architecture.zh-CN.svg)

**从音频开始**<br>
引擎先用 faster-whisper 转录，再区分说话人。随后将每个词的时间戳与发言时段对齐，生成带说话人标签的 Markdown 笔记。

**保留原字幕**<br>
引擎先区分说话人，再逐条检查字幕时间轴。每条字幕都要有有效的起止时间，并且整条字幕都要落在同一段发言内。

- **能对齐**　直接将原字幕与发言时段对齐，生成 Markdown。
- **不能对齐**　经你同意后，faster-whisper 会转录同一份音频。引擎用新的词级时间戳与已有的发言时段对齐，再生成 Markdown。如果拒绝转录，则保留原字幕，不添加说话人标签。

关闭说话人分离后，引擎会跳过声音分析和说话人对齐。使用原字幕时无需下载音频。Whisper 转录结果会被整理为易读段落，只有成功生成标注时才会显示说话人标签。

引擎同一时间只处理一个视频任务。可以查看各阶段进度、取消任务，也可以重新打开弹窗查看状态。完成的结果会持久化保存；引擎或 Windows 退出后，不会恢复被中断的内存任务。[查看处理流程](setup/engine/videomind/workflow.py) · [查看时间轴检查](setup/engine/videomind/get_result.py)

## 隐私与数据

转录和说话人分离都在本机运行。安装时需要联网下载依赖和模型，处理视频时可能访问原网站获取字幕或音频。启用可选的 Interpreter 后，内容可能发送给你配置的服务商。

<details>
<summary>转录稿、设置和模型存在哪里？</summary>

引擎将数据保存在项目的 `runtime/` 目录下。

- 已完成的视频剪藏结果和历史记录保存在 `cache/completed_markdown.json`（存储上限 128 MiB）。历史和缓存可分别管理；删除历史不会删除已导出的 Markdown 文件。
- 引擎设置保存在 `auth.json`。
- 模型保存在 `models/` 和 `diarization/`，日志、临时文件和本地原始笔记保存在对应的运行时目录。
- 浏览器偏好设置、模板和高亮存放于扩展自身的存储，与引擎缓存分开。

这些文件可能包含私人信息。需要长期保存的笔记，请另行导出到项目目录之外。

</details>

<br>

---

## 常见问题

<details>
<summary>一定要用 Obsidian、显卡或 API 密钥吗？</summary>

都不需要。你可以保存 Markdown 文件或复制正文，Whisper 在 CPU 上运行。首次下载可选的说话人模型时可能需要 Hugging Face 令牌。[查看模型授权](setup/SETUP.zh-CN.md#说话人模型授权)

</details>

<details>
<summary>哪些视频网站可以使用？</summary>

扩展可以识别 YouTube、哔哩哔哩、Vimeo 等[网站的视频网址](extension/src/videomind/video-input.ts)，也能探测其他页面的视频内容。识别成功并不保证能够下载：yt-dlp 的支持情况、访问限制、音轨和网络条件都会影响处理结果。

</details>

<details>
<summary>改了设置，为什么打开视频还是旧稿？</summary>

再次打开同一视频时，扩展可能直接恢复已保存的结果。要使用新模型，请先导出编辑稿，再选择「重新处理」。切换说话人分离后，弹窗也可能提示添加或去除说话人标签。

</details>

<details>
<summary>扩展连不上引擎，或下载一直没动静，怎么办？</summary>

核对扩展目录和 ID，看看 Setup 或 PowerShell 窗口是否还在等待输入。下载失败、缺少组件和连接异常的处理方法见[故障排查](docs/TROUBLESHOOTING.zh-CN.md)。

</details>

<details>
<summary>如何更新？</summary>

备份笔记和设置，同步更新源码与浏览器构建，在浏览器中重新加载扩展。如果使用本地引擎，再用当前 ID 运行 Setup。[更新与修复](setup/SETUP.zh-CN.md#更新与修复)

</details>

## 卸载

在浏览器的扩展管理页面移除 Clipper Plus。如果还安装了 Windows 引擎，**请先将整个项目目录备份到该目录之外**。卸载程序会删除该目录，包括历史记录、模型、其他文件和 `.git`。

双击 `uninstall.bat` 查看命令，再从项目目录之外的终端带 `--from-terminal` 参数执行。[卸载与恢复说明](setup/UNINSTALL.zh-CN.md)

---

## 参与贡献

欢迎[反馈问题或提出功能建议](https://github.com/KkkrisHan/Clipper-Plus/issues)。构建与开发监听命令、测试、代码结构和翻译说明见[贡献指南](CONTRIBUTING.zh-CN.md)。

## 致谢

本项目基于 [Obsidian Web Clipper](extension/VIDEOMIND_UPSTREAM.md) 和 [Defuddle](https://github.com/kepano/defuddle)，并使用 [Whisper](https://github.com/openai/whisper)、[faster-whisper](https://github.com/SYSTRAN/faster-whisper)、[yt-dlp](https://github.com/yt-dlp/yt-dlp)、[FFmpeg](https://ffmpeg.org/)、[pyannote ONNX](https://github.com/ben91lin/pyannote-onnx-community) 和 [ONNX Runtime](https://onnxruntime.ai/)。

演示与截图中的访谈片段出自 ConversationEDU 的 [*Interview with Steve Wozniak*](https://commons.wikimedia.org/wiki/File:Interview_with_Steve_Wozniak.webm)，采用 [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/) 许可。Clipper Plus 对片段进行了自动转录，并添加时间戳和说话人标签。

## 许可证

[MIT](LICENSE) · [上游 MIT 许可证与版权声明](extension/LICENSE)
