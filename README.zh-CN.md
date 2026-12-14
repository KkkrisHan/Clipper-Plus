<p align="right">
  <a href="README.md"><img src="https://img.shields.io/badge/Language-English-7048E8?style=for-the-badge" alt="Read the English README"></a>
</p>

<h1 align="center">
  <img src="assets/clipper-plus-cover.png" width="184" alt=""><br>
  Clipper Plus
</h1>

<p align="center">
  <strong>把视频里的对话变成可搜索的 Markdown 笔记。</strong>
</p>
<p align="center">
  用 Whisper 在本地转录，区分说话人，再导出文件或发送到 Obsidian。
</p>

<p align="center">
  <a href="CHANGELOG.zh-CN.md"><img src="https://img.shields.io/badge/0.1.4-7048E8?style=flat-square" alt="版本 0.1.4"></a>
  <a href="#2-加载浏览器扩展"><img src="https://img.shields.io/badge/Chrome_·_Edge_·_Safari_·_Firefox-7048E8?style=flat-square" alt="Chrome、Edge、Safari 和 Firefox"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/MIT-7048E8?style=flat-square" alt="MIT 许可证"></a>
</p>

<p align="center">
  <a href="#快速开始">快速开始</a> ·
  <a href="setup/SETUP.zh-CN.md">安装指南</a> ·
  <a href="#工作原理">工作原理</a> ·
  <a href="#常见问题">常见问题</a>
</p>

<br>

## 效果演示

<table>
  <tr>
    <td width="48%" align="center" valign="middle">
      <a href="assets/demo-video.gif"><img src="assets/demo-video.gif" width="384" alt="Clipper Plus 下载访谈音频、转录、区分说话人，最后打开可编辑的笔记。"></a>
    </td>
    <td width="52%" valign="middle">
      <p><strong>Steve Wozniak 访谈</strong></p>
      <p>在 00:00:14，两人同时开口。打开<a href="assets/example-output.png">转录笔记</a>，能看到同一行里的两个说话人标签。</p>
      <p><a href="https://commons.wikimedia.org/wiki/File:Interview_with_Steve_Wozniak.webm">原片</a>长 14 分 48 秒。<br>演示长 16 秒，处理过程已加速。</p>
    </td>
  </tr>
</table>

<br>

## Plus 多了什么？

Clipper Plus 基于 [Obsidian Web Clipper](https://github.com/obsidianmd/obsidian-clipper) 开发。平时用来剪藏文章的扩展，现在也能把一场对话保存为带时间戳的笔记。

### 本地视频转录

视频没有可用字幕时，[faster-whisper](https://github.com/SYSTRAN/faster-whisper) 会自动检测语言，用本机 CPU 转录音频。每段话前都有起始时间，搜索笔记找到想引用的内容后，就能回到原视频核对。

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

以上是格式示例。`[Speaker2&Speaker3]` 表示两人同时开口。引用前建议回听原声，尤其是简短回应和插话。

</details>

### 保留原字幕还是用 Whisper？

检测到可用字幕时，扩展会提供两个选项。

- **否，使用原字幕**　保留字幕原文。关闭说话人分离时，引擎会跳过音频下载。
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

扩展支持 **Chrome、Edge、Safari 和 Firefox**。剪藏网页、添加高亮、使用模板和阅读模式、导出 Markdown，完成前两步即可。

视频转录和说话人分离还需要本地引擎。第 3、4 步介绍如何在 64 位 Windows 10 或 11 上安装并验证引擎。

### 1. 获取 Clipper Plus

选一种方式获取文件，将项目放在固定、可写的独立文件夹中。

#### A. 从源码构建

安装 [Git](https://git-scm.com/downloads) 和带 npm 的 [Node.js](https://nodejs.org/en/download)，在 PowerShell 运行以下命令。构建已在 Node.js 24 上验证。

```powershell
git clone https://github.com/KkkrisHan/Clipper-Plus.git
Set-Location .\Clipper-Plus\extension
npm ci
npm run build
Set-Location ..
```

#### B. 从 Releases 下载

在 [Releases](https://github.com/KkkrisHan/Clipper-Plus/releases) 下载同一版本的 Source code (zip) 和对应浏览器的扩展压缩包，分别解压。包含 `setup` 的文件夹就是项目根目录。使用预构建扩展无需安装 Node.js。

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

Firefox 重启后会移除临时扩展。Safari 退出或经过 24 小时后会移除临时扩展。Apple 平台的应用打包和签名见 [Xcode 说明](extension/xcode/README.md)。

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
<summary>B. 先按清单检查环境</summary>

- [ ] 64 位 Windows 10 或 11、Windows PowerShell 5.1，已加载扩展。
- [ ] 项目目录可写，至少有 3 GiB 可用空间，较大模型需要[额外空间](#配置)，首次下载时可联网。
- [ ] Microsoft Visual C++ x64 运行库、64 位 Python 3.11–3.13、pip、venv 和 pywin32。
- [ ] PATH 中可找到 FFmpeg 和 FFprobe，另有 Deno 2.3.0 或更新版本。
- [ ] 如需区分说话人，已取得[模型访问权限](setup/SETUP.zh-CN.md#说话人模型授权)。

如果 PATH 中已有兼容的 Python，可以直接执行[只读诊断](setup/SETUP.zh-CN.md#只读诊断)。

```powershell
python .\setup\main.py --check
```

首次安装前，提示缺少项目虚拟环境属于正常情况。检查后仍需运行 Setup，由它创建虚拟环境、准备模型、保存配置、注册扩展 ID 并启动引擎。

</details>

### 4. 验证安装

看到 `[OK] Background Engine READY` 和 `Setup is complete.` 后即可关闭终端。

1. 打开一段简短的公开视频，点击 Clipper Plus。
2. 如果出现字幕选择，点击「是，转录音频」，等待正文中出现 Transcript。
3. 选择「保存文件...」，打开 Markdown 文件，检查时间戳和已启用的说话人标签。

<br>

---

## 使用方法

**保存视频笔记**<br>
在弹窗里校对正文、标题和来源，选择「添加到 Obsidian」「复制到剪贴板」或「保存文件...」。

**回看视频**<br>
回到原视频页面，或打开「设置 → 历史记录」。请先导出手动修改的内容，再点「重新处理」。处理成功后会覆盖已保存的正文。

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
- 切换模型时留意 PowerShell 的下载确认提示。关闭说话人分离时，可以保留模型供下次使用，也可以移除。

</details>

<br>

---

## 工作原理

开启说话人分离后，即使保留原字幕，引擎也需要下载音频来分析声音。处理顺序取决于文字的来源。

[![从音频开始时，先用 faster-whisper 转录，再区分说话人。保留原字幕时，先区分说话人，再检查时间轴，必要时经用户同意后改用 faster-whisper。最后对齐文本和发言时段，生成 Markdown。](assets/architecture.zh-CN.svg)](assets/architecture.zh-CN.svg)

**从音频开始**<br>
引擎先用 faster-whisper 转录，再区分说话人。随后将每个词的时间戳与发言时段对齐，生成带说话人标签的 Markdown 笔记。

**保留原字幕**<br>
引擎先区分说话人，再逐条检查字幕时间轴。每条字幕都要有有效的起止时间，并且整条字幕都要落在同一段发言内。

- **能对齐**　直接将原字幕与发言时段对齐，生成 Markdown。
- **不能对齐**　经你同意后，faster-whisper 会转录同一份音频。引擎用新的词级时间戳与已有的发言时段对齐，再生成 Markdown。如果拒绝转录，则保留原字幕，不添加说话人标签。

关闭说话人分离后，引擎会跳过声音分析和说话人对齐。[查看处理流程](setup/engine/videomind/workflow.py) · [查看时间轴检查](setup/engine/videomind/get_result.py)

## 隐私与数据

转录和说话人分离都在本机运行。安装时需要联网下载依赖和模型，处理视频时可能访问原网站获取字幕或音频。启用可选的 Interpreter 后，内容可能发送给你配置的服务商。

<details>
<summary>转录稿、设置和模型存在哪里？</summary>

引擎将数据保存在项目的 `runtime/` 目录下。

- 视频历史保存在 `cache/completed_markdown.json`。
- 引擎设置保存在 `auth.json`。
- 模型保存在 `models/` 和 `diarization/`。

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

扩展可以识别 YouTube、哔哩哔哩、Vimeo 等[网站的视频页面](extension/src/videomind/video-input.ts)。即使识别出网址，登录要求、访问限制或缺少可下载的音轨也可能导致处理失败。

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

在浏览器的扩展管理页面移除 Clipper Plus。如果还安装了 Windows 引擎，**请先备份整个项目目录**。卸载程序会删除该目录，包括历史记录、模型、其他文件和 `.git`。

双击 `uninstall.bat` 查看命令，再从项目目录之外的终端带 `--from-terminal` 参数执行。[卸载与恢复说明](setup/UNINSTALL.zh-CN.md)

---

## 参与贡献

欢迎[反馈问题或提出功能建议](https://github.com/KkkrisHan/Clipper-Plus/issues)。代码、测试和翻译的入口见[贡献指南](CONTRIBUTING.zh-CN.md)。

## 致谢

本项目基于 [Obsidian Web Clipper](extension/VIDEOMIND_UPSTREAM.md) 和 [Defuddle](https://github.com/kepano/defuddle)，并使用 [Whisper](https://github.com/openai/whisper)、[faster-whisper](https://github.com/SYSTRAN/faster-whisper)、[yt-dlp](https://github.com/yt-dlp/yt-dlp)、[FFmpeg](https://ffmpeg.org/)、[pyannote ONNX](https://github.com/ben91lin/pyannote-onnx-community) 和 [ONNX Runtime](https://onnxruntime.ai/)。

演示与截图中的访谈片段出自 ConversationEDU 的 [*Interview with Steve Wozniak*](https://commons.wikimedia.org/wiki/File:Interview_with_Steve_Wozniak.webm)，采用 [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/) 许可。Clipper Plus 对片段进行了自动转录，并添加时间戳和说话人标签。

## 许可证

[MIT](LICENSE) · [上游 MIT 许可证与版权声明](extension/LICENSE)
