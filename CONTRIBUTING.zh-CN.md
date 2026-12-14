# 参与 Clipper Plus 开发

[← 返回首页](README.zh-CN.md) · [English](CONTRIBUTING.md) · **简体中文**

## 反馈问题或建议功能

先搜索[已有 Issue](https://github.com/KkkrisHan/Clipper-Plus/issues)。反馈缺陷时，请写明复现步骤、预期结果、实际现象，以及浏览器、Windows 和 Clipper Plus 的版本。视频问题请补充字幕选项、Whisper 模型和说话人分离开关状态。简短的公开视频或自制测试样例有助于复现。

提出功能建议时，请描述想完成的任务，以及当前流程中遇到的困难。发布文字或截图前，请隐去令牌、私人网址、非公开转录内容和本机路径。

## 从哪里开始读代码

| 范围 | 入口 |
| --- | --- |
| 视频检测、弹窗和导出 | [扩展视频模块](extension/src/videomind/) |
| 原生通信和 Windows 进程间通信 | [原生通信程序](setup/engine/videomind/native_host.py)与[命名管道](setup/engine/videomind/ipc.py) |
| 音频、转录和说话人 | [处理流程](setup/engine/videomind/workflow.py)、[Whisper 转录进程](setup/engine/videomind/transcription.py)与[说话人对齐](setup/engine/videomind/get_result.py) |
| 安装和修复 | [PowerShell 启动脚本](setup/bootstrap.ps1)、[Python 主流程](setup/main.py)与 [Windows 集成](setup/windows_integration.py) |
| 翻译 | [扩展语言包](extension/src/_locales/)与[视频弹窗文案](extension/src/videomind/i18n.ts) |

## 构建与测试

准备好 Node.js 24 和 npm 后，从项目根目录打开 PowerShell，依次运行以下命令。

```powershell
Set-Location .\extension
npm ci
npm run typecheck
npm test
npm run build
Set-Location ..
```

日常修改视频模块时，可在 `extension/` 下运行 `npm run test:videomind` 和 `npm run build:chromium`。每次重新构建后，请[在对应的浏览器中重新加载扩展](README.zh-CN.md#2-加载浏览器扩展)。Chrome 和 Edge 共用 `dist_chromium/`。生产构建和开发监听使用独立目录：

| 目标 | 生产构建 | 开发监听 | 输出目录 |
| --- | --- | --- | --- |
| Chromium | `npm run build:chromium` | `npm run dev:chromium` | `dist_chromium/`、`dev_chromium/` |
| Firefox | `npm run build:firefox` | `npm run dev:firefox` | `dist_firefox/`、`dev_firefox/` |
| Safari | `npm run build:safari` | `npm run dev:safari` | `dist_safari/`、`dev_safari/` |

生产 ZIP 位于 `extension/builds/`，文件名为 `clipper-plus-<version>-<target>.zip`。`npm run dev` 默认选择 Chromium；`npm run build:cli` 和 `npm run build:api` 分别构建继承的剪藏 CLI 和 API，而不是 Windows 引擎。原生 Safari 打包方式见 [Safari 说明](extension/xcode/README.md)。

Windows 下的 Python 测试使用 [Setup](setup/SETUP.zh-CN.md) 准备好的虚拟环境。从项目根目录运行以下命令。

```powershell
Set-Location .\setup
.\.build\venv\Scripts\python.exe -m unittest discover -s tests
Set-Location ..
```

如需运行独立的卸载器测试，请使用可丢弃的 Windows 测试环境，并在项目根目录执行：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File setup\tests\uninstall.tests.ps1
```

构建成功仅验证打包产物，不能证明原生通信注册、浏览器运行行为或 Apple 签名正常。若修改了视频功能，请分别试用有字幕和无字幕的短视频，切换说话人分离，并对照弹窗检查导出的 Markdown。涉及安装或卸载时，建议使用可丢弃的 Windows 测试环境。[卸载程序](setup/UNINSTALL.zh-CN.md)会删除整个项目目录。

## 提交拉取请求

每次提交聚焦一个问题。修复缺陷时尽量附带回归测试，说明执行了哪些检查，以及仍有哪些已知失败项。若改动影响用户，请同步更新中英文文档。翻译完成后在窄弹窗中检查排版。请勿提交构建产物、`runtime/`、模型文件或本地配置。

修改继承自 Web Clipper 的代码时，请保留[上游署名](extension/VIDEOMIND_UPSTREAM.md)和[许可证](extension/LICENSE)。
