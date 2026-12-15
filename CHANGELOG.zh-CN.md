# Clipper Plus 更新记录

[← 返回首页](README.zh-CN.md) · [English](CHANGELOG.md) · **简体中文** · [GitHub Releases](https://github.com/KkkrisHan/Clipper-Plus/releases)

## 0.1.4 · 源码版本

当前仓库的[扩展清单](extension/src/manifest.chromium.json)标注为 0.1.4。构建和下载方式见[快速开始](README.zh-CN.md#快速开始)。

- **本地转录**。可以在设置中切换 Whisper 模型，调节 CPU 线程数和批处理大小。转录使用词级时间戳将长段语音分成易读的段落。
- **说话人分离**。在本机标注不同说话人及重叠发言。时间能对齐时可沿用原字幕，对不上时可以改用 Whisper。
- **视频笔记**。可以校对和编辑属性与正文，回看已完成的剪藏，也可以重新处理。替换旧结果前请先导出编辑稿。
- **安装与卸载**。[Windows 安装程序](setup/SETUP.zh-CN.md)准备本地工具和模型。[卸载程序](setup/UNINSTALL.zh-CN.md)检查组件归属，并报告未解除的文件占用。
- **扩展打包**。仅提供 Chromium（Chrome / Edge）构建，生成带版本号的 ZIP。Windows 安装程序为 Chrome 注册原生通信程序。

## 早期发布版本

| 版本 | 变化 |
| --- | --- |
| [0.1.3](https://github.com/KkkrisHan/Clipper-Plus/releases/tag/v0.1.3) | Setup 检测 Chrome 已加载的扩展，迁移旧设置时保留用户选择的 ID。随附的 `dist.zip` 内部仍显示扩展版本 0.1.0。 |
| [0.1.2](https://github.com/KkkrisHan/Clipper-Plus/releases/tag/v0.1.2) | Setup 支持自动安装 Deno。 |
| [0.1.1](https://github.com/KkkrisHan/Clipper-Plus/releases/tag/v0.1.1) | 修复安装时可指定当前 Chrome 扩展 ID。原生通信程序可以重新启动已停止的引擎。 |
| [0.1.0](https://github.com/KkkrisHan/Clipper-Plus/releases/tag/v0.1.0) | 首个公开发布版本。 |
