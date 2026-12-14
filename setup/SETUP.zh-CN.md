# Windows 安装指南

[← 快速开始](../README.zh-CN.md#快速开始) · [English](SETUP.md) · **简体中文** · [故障排查](../docs/TROUBLESHOOTING.zh-CN.md)

本指南按 [start_engine.bat](start_engine.bat)、[bootstrap.ps1](bootstrap.ps1) 和 [main.py](main.py) 的实际执行顺序编排。安装程序使用英文，下文保留关键提示原文。已有组件能正常使用时，Setup 会跳过相应下载。修复安装时还可能出现额外提问。

安装 Windows 引擎前，请先在 Chrome 中[加载 Chromium 扩展](../README.zh-CN.md#2-加载浏览器扩展)。Edge 可在其支持回退查找注册项的情况下使用同一通信程序，请在自己的浏览器个人资料中验证连接。本引擎注册流程不支持 Firefox 和 Safari。将项目放在本地磁盘上固定、可写的独立文件夹中。等正在运行的视频任务结束。至少预留 3 GiB 空间，[大模型需要更多空间](../README.zh-CN.md#配置)。首次下载需要联网。如需区分说话人，请先准备[模型授权](#说话人模型授权)。

## 扩展 ID

在包含 `setup` 和 `extension` 的项目根目录打开 PowerShell，按使用的浏览器选择一条启动命令。通信程序一次只允许一个扩展 ID 访问。

**Edge 或指定的 Chrome 个人资料**<br>
在当前个人资料的 `edge://extensions/` 或 `chrome://extensions/` 页面复制 Clipper Plus 的 ID。用以下命令直接传入 ID，跳过 Chrome 自动检测。

```powershell
$extensionId = Read-Host 'Paste the Clipper Plus extension ID'
.\setup\start_engine.bat --extension-id $extensionId
```

**Chrome 自动检测**<br>
保留 `chrome://extensions/` 页面，方便核对检测到的 ID。

```powershell
.\setup\start_engine.bat
```

> [!IMPORTANT]
> 在主流程询问是否确认安装**之前**，启动脚本就可能安装依赖并修改用户 PATH。如果只想检查现有环境，请使用[只读诊断](#只读诊断)。

### 手动准备系统依赖（进阶）

如果希望自行安装系统依赖，请准备 64 位 Windows、Visual C++ x64 运行库、带 pip 和 venv 的 64 位 Python 3.11–3.13、可正常导入的 pywin32，以及 PATH 中可执行的 FFmpeg 和 FFprobe。在项目根目录运行：

```powershell
python .\setup\main.py --check
python .\setup\main.py --install
```

第一条命令诊断环境，首次安装前缺少项目虚拟环境属于正常情况。第二条从下文第 5 步进入 Python 安装流程，跳过 bootstrap 的系统依赖检查和安装程序。Edge 或指定 Chrome 个人资料的用户需追加 `--extension-id` 和当前扩展 ID。Python 主流程仍会创建或修复虚拟环境、准备 Deno 和模型、注册通信程序并启动引擎。这并非另一套完全手动的引擎安装程序。

```mermaid
flowchart LR
    A["Windows 依赖检查"] --> B["扩展 ID 与模型选择"]
    B --> C["安装引擎与下载模型"]
    C --> D["注册通信程序"]
    D --> E["启动项与设置导入"]
```

## 第 1–4 步 · Windows 依赖检查

批处理文件启动 Windows PowerShell 5.1，检查系统是否为 64 位 Windows，并准备 `setup/.tools/downloads/`。看到 `[CHECK]` 或 `[OK]` 时无需输入。

| 步骤 | 检查与安装 |
| --- | --- |
| 1. Visual C++ | 检查 Microsoft Visual C++ Redistributable x64，版本不低于 14.44.35211.0。若版本过低或缺失，下载官方安装程序，验证微软签名，然后请求管理员授权。若提示需要重启，请按提示操作。 |
| 2. Python | 检查 64 位 Python 3.11–3.13、pip，以及能否创建可用的临时虚拟环境。依次查找项目内的 Python、PATH 和 Python 启动器。找不到可用版本时，校验 Python 3.13.17 安装包的 SHA-256，为当前用户安装到 `setup/.tools/`，不将其加入 PATH。 |
| 3. 音视频工具 | 检查 `ffmpeg -version` 和 `ffprobe -version` 能否正常执行。若其中一项不可用，复用本地副本，或校验并解压 FFmpeg 9.1 Essentials ZIP。使用项目内的副本时，会将其 `bin` 目录加入当前进程和用户 PATH。 |
| 4. Windows 接口 | 检查运行 Setup 的 Python 能否导入所需的 pywin32 模块。缺失时安装 `pywin32==311`。基础解释器使用当前用户的包目录。再次验证导入，显示版本和位置。 |

## 第 5–9 步 · 确认安装

**5. 系统检查**。检查 Windows 10/11、Python、FFmpeg、FFprobe、项目目录、写入权限和可用空间。未满足必要条件时会停止。此处检查不能替代 bootstrap 对 64 位环境、VC++ 或 pywin32 的验证。

**6. 识别安装状态**。`Clipper Plus Setup` 后会显示安装状态。全新安装会创建环境，已有安装、部分安装或升级会尽量复用现有组件。如果配置损坏，Setup 可能询问是否备份并按默认值恢复。默认的 **no** 会取消操作。输入 **yes** 才会允许恢复，覆盖损坏的配置前会先验证备份。

**7. 核对扩展 ID**。传入 `--extension-id` 时，Setup 直接验证指定的 ID。否则请与 `chrome://extensions/` 里 Clipper Plus 卡片上的 ID 比对。只有一个匹配项时可按回车；存在多个匹配项时，请输入实际使用的扩展 ID；没有检测结果时，手动粘贴当前 ID。显式传入的 ID 仅校验格式，不能证明浏览器已成功连接。ID 由 32 个 `a` 到 `p` 的小写字母组成。[连接问题排查](../docs/TROUBLESHOOTING.zh-CN.md#连接引擎)

**8. 确认安装或修复**。检查屏幕上的 Runtime 和 Python 环境路径，随后会看到以下提示。

```text
Apply installation or repair? Type yes or no [yes]:
```

按回车或输入 `yes` 继续。输入 `no` 停止主安装流程，此前已安装的依赖会保留。

**9. 选择 Whisper 模型**。用 ↑/↓ 选择，回车确认。如果终端显示数字菜单，按屏幕上的编号输入。全新安装默认选中 `small`，修复时预选当前模型。准备运行环境之前，Setup 会根据所选模型[再次检查磁盘空间](environment.py)。

## 第 10–15 步 · 准备引擎和模型

**10. Python 虚拟环境**。Setup 会让空闲的引擎退出。若仍有任务运行，需等待任务结束。随后创建或修复 `setup/.build/venv/`，按需安装[运行依赖](requirements.txt)、[构建工具](requirements-build.txt)和[引擎](engine/)，并检查是否缺包或存在冲突。

如果已安装的 yt-dlp 比推荐版本（当前为 `2026.12.06`）更新，选 `1` 保留当前版本（默认），选 `2` 先卸载再安装推荐版本，选 `3` 直接安装推荐版本。

**11. Deno**。检查已保存的路径并查找 2.3.0 或以上版本。若缺失，下载官方 Windows 发行包和校验文件，验证后安装到项目的 `runtime/tools/deno/deno.exe`。

**12. 旧数据迁移**。将符合条件的旧版 VideoMind 历史记录、日志、临时文件、原始 Markdown 和已缓存的 faster-whisper 模型复制到 `runtime/` 并校验。原文件会保留。已有模型缓存可能需要额外的磁盘空间。

**13. 验证下载组件**。检查 yt-dlp 能否加载 yt-dlp-ejs 并使用所选的 Deno。成功后会显示 `[OK] Dependencies` 和三者的版本号。

**14. 准备 Whisper**。检查 `runtime/models/hub/`，从 Hugging Face 下载缺失的文件，在 CPU 上以 INT8 模式加载模型。等到出现 `Whisper model verified.` 再继续。较大的模型可能需要下载一段时间。

**15. 是否区分说话人**。菜单默认选中 **Yes**，修复时也是如此。按回车前请先核对选项。

```text
Use speaker diarization?
 > Yes
   No
```

- **Yes** 会准备 [pyannote ONNX 及依赖](load_diarization.py)，检查已有文件，将缺失或损坏的模型下载到 `runtime/diarization/`，并在 CPU 上验证。完成后会出现 `Speaker diarization is ready.`。
- **No** 会关闭说话人标注，跳过这部分安装，保留已安装的模型文件。以后可以在**设置 → 常规 → 说话人分离**中开启。

### 说话人模型授权

下载缺失或无效的 PLDA 文件时，需要获得受限模型的访问权限。这些文件用于把同一人的发言归为一组。令牌用于授权下载，声音分析在本机完成。

1. 登录 Hugging Face，在 [pyannote/speaker-diarization-community-1](https://huggingface.co/pyannote/speaker-diarization-community-1) 页面接受模型使用条件。
2. 使用已有访问权限的 Hugging Face 登录状态，或创建能读取该模型的[只读令牌](https://huggingface.co/settings/tokens)。
3. 如果看到 `Hugging Face token (hidden):`，在 Setup 终端内粘贴令牌并按回车。输入时屏幕不会显示字符。请勿把令牌写进命令、截图或问题反馈中。

本地文件已通过验证时，无需重新下载。授权失败时可以重新运行 Setup，选 **No** 先完成 Whisper 安装。[下载问题排查](../docs/TROUBLESHOOTING.zh-CN.md#模型下载)

## 第 16–21 步 · 连接浏览器扩展并完成安装

**16. 写入配置**。Setup 写入并重新读取 `runtime/auth.json`，其中包括扩展 ID、模型、说话人分离开关、资源参数和路径。若安装过程中配置被其他操作更改，请重新运行 Setup 以保留最新设置。

**17. 注册 Native Messaging Host**。Setup 用 PyInstaller 构建通信程序，或复用仍然有效的版本。`runtime/host/native-host.json` 只允许指定的扩展 ID 访问。注册位置是当前用户的 `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.videomind.host`。

找不到对应的 Edge 注册项时，[Microsoft Edge 也会检查这个位置](https://learn.microsoft.com/en-us/microsoft-edge/extensions/developer-guide/native-messaging)。即使传入的是 Edge 的扩展 ID，下面的安装状态仍会显示 Chrome。Setup 不会另外写入 Edge 注册项，也不能同时注册两个不同的扩展 ID。

**18. 启动后台引擎**。引擎作为独立进程运行。Setup 通过 Windows 命名管道等待引擎就绪，请确认看到以下两行。

```text
[OK] Native Messaging Host registered for the current Chrome Extension.
[OK] Background Engine READY independently of Setup.
```

**19. 登录时自动启动**。输入 `Y` 创建或更新当前用户的 Windows 计划任务。首次安装选 `N` 时，浏览器可以在需要时通过通信程序启动引擎。已有登录任务时，Setup 会询问是否保留，移除时可能需要再次确认。当前引擎会继续运行。

**20. 可选的 Obsidian 设置导入**。Setup 从 Obsidian 本地登记信息中列出可用仓库。如需模板，请输入原版 Web Clipper 的 **Export all settings** 导出文件路径。直接回车会跳过模板文件。询问是否合并时，输入 `yes` 暂存列出的仓库名和模板，或接受默认的 `no` 跳过。下次打开 Clipper Plus **设置**时会合并暂存内容，已有设置会保留。已暂存或完成的迁移不会重复执行。如果暂存过程出现应用错误，Setup 会显示提示，但不会撤销已完成的引擎安装。

**21. 完成**。等待最后一条消息，再按任意键关闭批处理窗口。

```text
Setup is complete. Closing Setup does not stop the background Engine.
```

[用一段视频测试转录和导出](../README.zh-CN.md#4-验证安装)。普通网页可以剪藏，只能说明浏览器扩展已经正常加载。

## 只读诊断

请从项目根目录使用兼容的 Python 直接运行 `--check`。批处理启动器会进入安装流程。

```powershell
python .\setup\main.py --check
```

如果只安装了项目内的 Python，且虚拟环境已创建，可使用以下命令。

```powershell
.\setup\.build\venv\Scripts\python.exe .\setup\main.py --check
```

- `[MISSING]` 表示缺少某项依赖。刚下载源码时通常还没有项目虚拟环境。
- `[REPAIR]` 表示环境损坏或包版本冲突，可让 Setup 尝试修复。
- 退出码 `0` 表示系统、虚拟环境和 Deno 检查通过。安装状态另行显示。即便各项都是绿色，`Partial Installation` 仍可能意味着配置、模型或浏览器连接尚未就绪。

## 更新与修复

1. 导出编辑过的笔记，将 `runtime/` 和本地改动备份到项目目录之外。等待视频与模型任务结束。
2. 使用 Git 的用户更新源码后，在 `extension/` 下运行 `npm ci` 和 `npm run build`。使用发布包的用户请配套更新同一版本的源码和扩展 ZIP。尽量保持扩展目录不变。
3. 在 `chrome://extensions/` 或 `edge://extensions/` 重新加载 Clipper Plus。若路径已变更，请加载新文件夹并再次核对 ID。
4. 回到项目根目录，重新运行[对应浏览器的启动命令](#扩展-id)。确认扩展 ID、模型、说话人分离和登录启动选项，然后[测试一段新视频](../README.zh-CN.md#4-验证安装)。

如果只需修复引擎，且扩展文件完好，可以跳过重新构建。[故障排查](../docs/TROUBLESHOOTING.zh-CN.md) · [卸载说明](UNINSTALL.zh-CN.md)
