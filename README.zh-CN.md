<p align="right">
  <a href="README.md"><img src="https://img.shields.io/badge/Language-English-7048E8?style=for-the-badge" alt="Read the English README"></a>
</p>

<p align="center">
  <img src="assets/clipper-plus-cover.png" width="440" alt="Clipper Plus 标志：紫色背景上的文档、回形针与视频图标">
</p>

<h1 align="center">Clipper Plus</h1>

<p align="center">
  <strong>剪藏网页，把视频语音变成可编辑的 Markdown。</strong>
</p>

<p align="center">
  <a href="CHANGELOG.zh-CN.md"><img src="https://img.shields.io/badge/Version-0.1.4-7048E8?style=flat-square" alt="版本 0.1.4"></a>
  <a href="#2-加载浏览器扩展"><img src="https://img.shields.io/badge/Chrome%20%26%20Edge-Manifest%20V3-7048E8?style=flat-square" alt="Chrome 和 Edge：Manifest V3"></a>
  <a href="#3-配置本地引擎"><img src="https://img.shields.io/badge/Local%20engine-Windows%2010%2F11-7048E8?style=flat-square" alt="本地引擎：Windows 10/11"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-7048E8?style=flat-square" alt="MIT 许可证"></a>
</p>

<p align="center">
  <a href="#clipper-plus-是什么">Clipper Plus 是什么?</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#工作原理">工作原理</a> ·
  <a href="#常见问题">常见问题</a>
</p>

<br>

## Clipper Plus 是什么？

Clipper Plus 基于 [Obsidian Web Clipper](https://github.com/obsidianmd/obsidian-clipper) 开发。保留原版的网页正文与元数据提取、模板、高亮、阅读模式和保存功能。并增加对无字幕视频的本地视频转录，以及可选的区分说话人。

### 效果演示

<table>
  <tr>
    <td width="48%" align="center" valign="middle">
      <a href="assets/demo-video.gif"><img src="assets/demo-video.gif" width="384" alt="Clipper Plus 下载访谈音频、转录、区分说话人，最后打开可编辑的笔记。"></a>
    </td>
    <td width="52%" valign="middle">
      <p><em>演示视频来源：<a href="https://commons.wikimedia.org/wiki/File:Interview_with_Steve_Wozniak.webm">Interview with Steve Wozniak</a>，作者 ConversationEDU，采用 <a href="https://creativecommons.org/licenses/by/3.0/">CC BY 3.0</a> 许可协议。
      <p>Clipper Plus 对访谈片段进行了转录和区分说话人。</p>
      <p><a href="https://commons.wikimedia.org/wiki/File:Interview_with_Steve_Wozniak.webm">原片</a>长 14 分 48 秒。<br>演示处理过程已加速。</p></em></p>
    </td>
  </tr>
</table>
<br>

---

### 本地视频转录

视频没有可用字幕时，[faster-whisper](https://github.com/SYSTRAN/faster-whisper) 会自动检测语言，用本机 CPU 转录音频。Whisper 生成词级时间戳，引擎再将文字整理成带时间戳的段落，方便回到原视频核对引用。

当视频有可用字幕时，就会提供两个选项:

- **否，使用原字幕**　显示字幕原文
- **是，转录音频**　使用 Whisper 重新转录，如上所述。 原字幕漏字时，可以试试这个选项。

<p align="center">
  <img src="assets/subtitle-choice.png" width="350" alt="扩展弹窗提供转录音频和使用原字幕两个选项。">
</p>




<br>


### 区分说话人

在setup过程或设置中打开「说话人分离」，[本地视频转录](#本地视频转录)结束后[pyannote-onnx](https://github.com/ben91lin/pyannote-onnx-community)会对视频进行说话人识别



<br>

### 时间戳对齐

若打开了「说话人分离」，在获取结果前会把[本地视频转录](#本地视频转录)的结果和[区分说话人](#区分说话人)的结果进行时间戳对齐，以达成下面例子的格式：

```
[00:01:02] [Speaker1] 成功了吗？
[00:01:05] [Speaker2] 第三次才成功。
```

若未打开「说话人分离」，[本地视频转录](#本地视频转录)的结果将作为最终结果，格式：

```
[00:01:02] 成功了吗？
[00:01:05] 第三次才成功。
```


若「说话人分离」打开 且 [本地视频转录](#本地视频转录)阶段选择使用字幕原文，若时间戳无法对齐，就会提供两个选项:

- **是，转录音频**　保存说话人识别结果，使用faster-whisper进行转录以获得词级时间戳，完成后重新对齐
- **否，放弃说话人识别**　显示原字幕

<p align="center">
  <img src="assets/align-choice.png" width="350" alt="原字幕无法与说话人区间对齐时，扩展弹窗提供转录音频和放弃说话人识别两个选项。">
</p>

<br>

### 完整的任务流程

[![检测到原字幕后可选择是否强制转录。选择强制转录或没有字幕时，先用 faster-whisper 转录，再区分说话人。保留原字幕时，先区分说话人，再检查时间轴，必要时经用户同意后改用 faster-whisper。可对齐的路径生成带相应标签的 Markdown；拒绝重新转录时保留原字幕，不添加标签。](assets/architecture.zh-CN.svg)](assets/architecture.zh-CN.svg)

<br>

### 结果样例

[![Obsidian 笔记中保留了视频来源和时间戳，00:00:14 处标出了同时说话的两人。](assets/example-output.png)](assets/example-output.png)

<br>

---

## 快速开始

0.1.4 仅提供 **Chromium（Chrome / Edge）** 扩展构建。普通网页剪藏无需本地引擎。

如需完整的视频处理功能，请使用 **64 位 Windows 10 或 11 和 Chrome或Edge浏览器**。

### 1. 获取 Clipper Plus

#### A. 从源码构建

安装 Git 和 npm ，在 PowerShell 运行以下命令。建议使用 Node.js 24 作为构建环境。

```powershell
git clone https://github.com/KkkrisHan/Clipper-Plus.git
Set-Location .\extension
npm ci
npm run build
```

#### B. 从 Releases 下载

在 [Releases](https://github.com/KkkrisHan/Clipper-Plus/releases) 下载扩展压缩包，再下载同一版本的 **Source code (zip)**。将源码和扩展分别解压到固定文件夹。

</details>

### 2. 加载浏览器扩展

从源码构建时，在 `extension/` 下找到dist_chromium。下载压缩包时，找到解压后直接包含 `manifest.json` 的文件夹。

| 浏览器 | 加载方式 |
| --- | --- |
| Chrome | 打开 `chrome://extensions/`，启用开发者模式。选择「加载已解压的扩展程序」，打开 `dist_chromium`。 |
| Edge | 打开 `edge://extensions/`，启用开发人员模式。选择「加载解压缩的扩展」，打开 `dist_chromium`。 |


### 3. 安装依赖与配置本地引擎

#### A. 直接运行 Setup

双击运行.\setup\start_engine.bat，跟随指引安装。[它会...](setup/SETUP.zh-CN.md) 

<details>
<summary>
B. 手动准备依赖（进阶）</summary>

- [ ] 64 位 Windows 10 或 11、Windows PowerShell 5.1，已加载扩展。
- [ ] 项目目录可写，至少有 3 GiB 可用空间，较大模型需要[额外空间](#配置)，首次下载时可联网。
- [ ] Microsoft Visual C++ x64 运行库、64 位 Python 3.11–3.13、pip、venv 和 pywin32。
- [ ] PATH 中的 FFmpeg 和 FFprobe。Deno 2.3.0 或更新版本。
- [ ] 运行.\setup\start_engine.bat,检查是否齐全然后跟随指引配置本地引擎
</details>

### 4. 验证安装

看到 `[OK] Background Engine READY` 和 `Setup is complete.` 后即可关闭终端。

<br>

---

## 使用方法

**剪藏文章**<br>
在网页上直接点击扩展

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

演示与截图中的访谈片段出自 ConversationEDU 的 [*Interview with Steve Wozniak*](https://commons.wikimedia.org/wiki/File:Interview_with_Steve_Wozniak.webm)，采用 [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/) 许可。Clipper Plus 对片段进行了whisper转录，并添加说话人标签。

## 许可证

[MIT](LICENSE) · [上游 MIT 许可证与版权声明](extension/LICENSE)
