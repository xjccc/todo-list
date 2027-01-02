# 桌面待办清单发行说明

每个稳定版本使用独立 Markdown，功能介绍来自对应版本的实际代码，不代表已经公开发布。

- [v0.8.1 · 录入、勾选与恢复预览](release-notes/v0.8.1.md)
- [v0.8.0 · 用一句话安排桌面操作](release-notes/v0.8.0.md)
- [v0.7.0 · 自定义操作与执行中心](release-notes/v0.7.0.md)
- [v0.6.1 · 启动修复、AI 识别与窗口管理](release-notes/v0.6.1.md)
- [v0.6.0 · 智能录入、计划与提醒中心](release-notes/v0.6.0.md)
- [v0.5.0 · 悬浮窗定位与快捷录入时间](release-notes/v0.5.0.md)
- [v0.4.1 · Windows 无证书双端发行](release-notes/v0.4.1.md)
- [v0.4.0 · 到期提醒与全屏动效](release-notes/v0.4.0.md)
- [v0.3.0 · 快捷编辑与截止时间](release-notes/v0.3.0.md)
- [v0.2.0 · 桌面体验与快捷录入](release-notes/v0.2.0.md)（对应此前已签名的候选，不包含 #7 的后续搜索和编辑）
- [v0.1.0 · 本机待办](release-notes/v0.1.0.md)

新版本需要在合并前添加 `docs/release-notes/vX.Y.Z.md`，与项目四处版本一致。签名流水线从待构建的精确提交读取此文件，自动追加实际平台的安装方式、资产名称、Windows Authenticode 状态、校验与验收说明，并生成 Release 草稿；不会自动公开。不得把未纳入实际构建的功能写入旧版本说明。
