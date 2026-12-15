# Setup · 执行流程

[← 返回首页](../README.zh-CN.md) · [English](SETUP.md) · **简体中文**

从 `start_engine.bat` 启动到后台引擎就绪，Setup 按以下顺序执行。已经通过检查的组件会直接复用，仅在需要时下载、安装或修复。下文以默认安装流程为准。

`start_engine.bat` → `bootstrap.ps1` → `main.py` → `Engine READY`

---

## 01 · Bootstrap

[bootstrap.ps1](bootstrap.ps1)

### 1. 启动与初始化

批处理文件启动 Windows PowerShell 5.1，传递启动参数。Bootstrap 检查 PowerShell 版本及 64 位 Windows 环境，启用 TLS 1.2，并创建 `setup/.tools/downloads/`。

### 2. Visual C++ Runtime

检查 Microsoft Visual C++ Redistributable x64 是否达到 `14.44.35211.0`。

- **已满足**：直接使用现有运行库。
- **缺失或版本过低**：下载安装程序，验证微软数字签名，申请管理员授权并执行安装，再次检查版本。

### 3. Python

依次查找项目内的 Python、PATH 中的 Python 和 Python 启动器登记的解释器。验证其为 64 位 Python 3.11–3.13，且 pip 和临时虚拟环境均可正常使用。

若没有可用的解释器，则下载 Python 3.13.17，校验 SHA-256，并安装至 `setup/.tools/python-3.13.17/`，不添加至 PATH。安装后重新验证。

### 4. FFmpeg / FFprobe

检查两个可执行文件是否均可运行。若系统版本不可用，优先复用项目内的副本；否则校验并解压 FFmpeg 9.1 Essentials ZIP。

使用项目内副本时，将其 `bin/` 加入当前进程与当前用户的 PATH。若已有项目内目录不完整，则保留该目录并停止。

### 5. pywin32

检查运行 Setup 的 Python 能否导入所需的 Windows 接口模块。若包缺失，则安装 `pywin32==311`；基础解释器使用用户级包目录，虚拟环境使用自身的包目录。

验证通过后显示 pywin32 的版本和安装位置，并以 `--install` 模式启动 Python Setup。

---

## 02 · 确定安装配置

[main.py](main.py) · [environment.py](environment.py)

<a id="只读诊断"></a>

### 6. 系统检查

检查 Windows、Python、FFmpeg、FFprobe、项目目录是否存在及可写，以及磁盘是否至少剩余 3 GiB。必要条件不满足时停止。

独立的 `--check` 模式仅检查系统、虚拟环境、依赖和 Deno，不执行以下安装步骤；默认启动流程不进入该模式。实际诊断命令见[故障排查](../docs/TROUBLESHOOTING.zh-CN.md#还没选模型安装就停了)。

<a id="更新与修复"></a>

### 7. 识别安装状态与读取配置

根据 Runtime、现有配置、虚拟环境及依赖情况识别安装状态。更新前先备份笔记、设置和项目数据，同步更新源码与扩展构建并重新加载扩展；修复或更新本地引擎时，从项目根目录运行 `.\setup\start_engine.bat`，按提示确认当前 ID 和安装或修复。

| 状态 | 含义 |
| --- | --- |
| `Fresh Installation` | 全新安装 |
| `Existing Installation` | 已有安装 |
| `Partial Installation` | 安装不完整 |
| `Upgrade / Repair` | 需要升级或修复 |
| `Broken Installation` | 配置损坏 |

读取现有配置并保留可复用的设置；若配置损坏，询问是否备份并使用默认配置恢复，默认不恢复。实际备份在写入新配置之前完成。

<a id="扩展-id"></a>

### 8. 确认扩展 ID

打开 `chrome://extensions` 或 `edge://extensions`，找到 **Clipper Plus** 的扩展卡片，复制其中显示的 **ID**。

<p align="center">
  <img src="../assets/extension-id.png" alt="Clipper Plus extension ID example" width="520">
</p>

<p align="center"><sub>上图中的 ID 仅为示例，请以你自己浏览器中显示的 ID 为准。</sub></p>

Setup 只自动扫描 Chrome 用户配置目录（`%LOCALAPPDATA%\Google\Chrome\User Data`）：找到唯一 ID 时作为默认值；找到多个时列出候选并要求选择；未找到时手动输入，无法核实的旧 ID 不会作为默认值。若检测到候选，输入候选之外的 ID 会报错。使用 Edge 或其他 ID 时，在项目根目录按[手动指定 ID 的命令](../docs/TROUBLESHOOTING.zh-CN.md#连接引擎)运行 Setup；`--extension-id` 跳过自动检测及交互输入，但仍校验格式。ID 必须为 **32 个 `a`–`p` 的小写字母**，Native Host 仅授权当前配置中的一个 ID。

### 9. 确认安装

显示 Runtime 目录与项目 Python 虚拟环境路径，等待安装或修复确认。

```text
Apply installation or repair? Type yes or no [yes]:
```

确认后继续；否则结束主安装流程。Bootstrap 已完成的依赖安装不会因此回退。

### 10. 选择 Whisper 模型

```text
Select a Whisper model:
   tiny      - Fastest, lower accuracy
   base      - Recommended for most users
 > small     - Better accuracy, slower
   medium    - Higher resource requirements
   large-v3  - Highest resource requirements
Use Up/Down arrow keys to select. Press Enter to confirm.
```

使用 ↑ / ↓ 选择模型，按 Enter 确认。全新安装默认选中 `small`，已有安装预选当前配置的模型；终端不支持方向键菜单时，按对应编号选择。

选择完成后，根据模型及本地缓存情况再次检查所需磁盘空间。

---

## 03 · 准备运行环境与模型

### 11. 进入维护状态

获取引擎启动锁，防止安装期间其他入口启动引擎。若引擎正在运行，则请求其在空闲状态下退出；存在活动任务或无法安全停止时，结束本次安装。

### 12. 创建 Runtime 与 Python 环境

创建并检查 `runtime/` 及其缓存、日志、模型、临时文件、迁移数据、原始笔记和通信程序目录。

检查 `setup/.build/venv/`：

- **环境正常**：直接复用。
- **环境缺失或损坏**：创建或重建虚拟环境。
- **pip 或依赖异常**：修复 pip，按需安装 [运行依赖](requirements.txt)、[构建依赖](requirements-build.txt) 和 [本地引擎](engine/)。

最后检查模块导入、包版本及 `pip check` 的结果。

### 13. 确定 yt-dlp 版本

推荐版本为 `2026.12.06`。旧版本或缺失的依赖通过环境修复处理；若已安装更新的版本，则额外询问：

| 选项 | 执行操作 |
| --- | --- |
| 1 · Keep the current version | 保留现有版本（默认） |
| 2 · Uninstall, then install | 卸载后安装推荐版本 |
| 3 · Install directly | 直接安装推荐版本 |

### 14. Deno

检查配置中保存的 Deno 路径，再查找 Runtime、PATH 与常见安装目录中的 Deno 2.3.0 或以上版本。

若未找到，自动下载官方发行包和校验文件，验证 SHA-256 与可执行文件后安装至 `runtime/tools/deno/deno.exe`。

### 15. 迁移旧数据(如有)

检测旧版 VideoMind（如有）数据及模型缓存，按需复制历史缓存、日志、临时文件、原始 Markdown 和 Whisper 模型至 `runtime/`，校验复制结果并记录迁移状态。原始文件保留，已完成的迁移不重复执行。

### 16. 验证下载组件

通过项目虚拟环境验证 yt-dlp、yt-dlp-ejs 与 Deno 的实际可用性，成功后显示三者版本。

### 17. 准备 Whisper 模型

自动下载第 10 步所选的 Whisper 模型；若已有完整缓存则直接复用，并以 CPU / INT8 模式加载验证，无需再次选择。

```text
Whisper model verified.
```

### 18. 说话人分离

```text
Use speaker diarization?
 > Yes
   No
```

默认选中 **Yes**。

- **Yes**：检查并修复 pyannote ONNX 及相关依赖；检查本地模型，下载缺失或损坏的文件，并执行 CPU 模型与 PLDA 验证。
- **No**：跳过模型准备，将说话人分离设为关闭，保留已有模型。

<a id="说话人模型授权"></a>

**模型授权（仅在需要下载受限模型时）**：Setup 优先使用已有 Hugging Face 凭据；没有可用凭据或首次授权被拒绝时，显示模型使用条件及令牌页面，并通过隐藏输入获取具有读取权限的令牌。授权失败则停止该次安装。

模型验证成功后显示 `Speaker diarization is ready.`。

[load_diarization.py](load_diarization.py)

---

## 04 · 注册与启动引擎

### 19. 写入配置

将扩展 ID、Whisper 模型、说话人分离状态、资源参数和运行路径写入 `runtime/auth.json`，再重新读取验证。

写入前检查配置是否在安装期间被修改；恢复损坏配置时，先创建并验证备份。发现冲突或备份失败时停止写入。

### 20. 注册 Native Messaging Host

根据通信程序文件及源码指纹，决定复用现有程序或通过 PyInstaller 重新构建。

生成 `runtime/host/native-host.json` 和配置位置记录，仅允许当前指定的扩展 ID 连接。随后在当前 Windows 用户的注册表中登记通信程序：

```text
HKCU\Software\Google\Chrome\NativeMessagingHosts\com.videomind.host
```

[windows_integration.py](windows_integration.py)

### 21. 启动后台引擎

启动或复用后台 Engine，通过 Windows 命名管道进行健康检查，等待 READY 响应。成功时显示：

```text
[OK] Native Messaging Host registered for the current Chrome Extension.
[OK] Background Engine READY independently of Setup.
```

### 22. Windows 登录时自动启动

**首次安装（尚无登录任务）**

```text
Would you like Clipper Plus to start automatically when you sign in to Windows? [Y] Yes / [N] No:
```

- **Y**：创建登录计划任务，之后每次登录 Windows 时自动启动引擎。

  ```text
  [OK] Clipper Plus will start when the current Windows user signs in.
  ```

- **N**：不创建登录任务。当前引擎继续运行，以后扩展需要时 Native Messaging Host 可按需启动引擎，无需每次登录 Windows 都运行 Setup。

  ```text
  Automatic startup is disabled. The Native Messaging Host can start the Engine when Chrome next requests it.
  ```

**已有登录任务**

若当前自动启动已启用，终端显示：

```text
Current Windows login startup: enabled.
Keep automatic startup when you sign in? [Y]es / [N]o [yes]:
```

若当前已禁用，则显示 `disabled.`，默认选项为 `[no]`。

选择 **Y** 会创建或更新登录任务。选择 **N** 时，若已有属于 Clipper Plus 的登录任务，则进一步询问：

```text
Remove the existing Clipper Plus login task? [y/N] [no]:
```

- **Y**：移除登录任务，显示 `[OK] Clipper Plus login startup was disabled; the current Engine remains running.`。
- **N**（默认）：保留原有登录任务。

无论是否启用登录自启动，当前后台引擎均继续运行。

### 23. Obsidian 设置迁移

若尚未暂存或完成迁移，读取 Obsidian 的本地仓库登记信息，列出已验证的仓库，并询问官方 Web Clipper 设置导出文件的路径。

存在可迁移内容时，询问是否合并，默认不合并。确认后暂存仓库和模板；下次打开扩展设置时执行合并，保留已有设置。迁移阶段的应用错误不会撤销已完成的引擎安装。

### 24. 完成

```text
Setup is complete. Closing Setup does not stop the background Engine.
```

Setup 返回退出码，批处理文件在结束前暂停；后台引擎独立运行。任一必需步骤失败时，启动器报告错误及失败退出码，而不会继续执行后续安装步骤。
