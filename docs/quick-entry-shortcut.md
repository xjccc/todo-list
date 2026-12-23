# 全局快捷输入

默认不启用。macOS 建议 ⌘+Shift+Space，Windows 建议 Ctrl+Shift+Space；保留 Spotlight、Win+Space、任务管理器等系统组合。配置页允许修改最后一个触发键，限定 Space、A–Z（不含 Q）、F6–F12，不能提交任意系统组合。选择自定义键仍可能与系统或其他应用冲突，系统登记结果不是实际按键送达证明。只在应用仍运行时有效；退出释放快捷键，不自动开机启动。

使用官方固定版本 `tauri-plugin-global-shortcut 2.4.1` 的 Rust API，未给 WebView 开放插件登记/注销权限。初始化失败不阻塞现有离线待办。注册发生于用户保存启用后，或本次启动恢复已保存的启用偏好。重绑先尝试新键，系统拒绝时不覆盖旧偏好；系统及 SQLite 设置写入均成功后才切换活跃绑定。若回滚不完整会明确提示，不把未确认的注册包装为可用。相关接口见 [官方逐版本源码](https://github.com/tauri-apps/plugins-workspace/blob/global-shortcut-v2.4.1/plugins/global-shortcut/src/lib.rs) 与 [Tauri 插件文档](https://v2.tauri.app/plugin/global-shortcut/)。

快捷输入使用独立的初始隐藏窗口，支持 Enter 新增今天待办、Esc 或关闭按钮隐藏，不启动主窗口、不改变主窗口悬浮/贴边/菜单栏模式。以现有 SQLite `Store::apply` 创建任务并保留操作 ID；在保存响应未确认时以完全相同的任务及操作 ID 重试，不能编辑该未确认请求，隐藏后再次唤起还可重试。确认成功才清空；窗口隐藏失败不会重复写入。主窗由独立 revision 通知重读有效任务，避免覆盖进行中的主窗编辑。无 AI、网络或任务读取权限。仅新增 quick-entry 窗口专用只读外观 IPC（原生材质、主题和表面模式三个枚举），禁止主窗口或远程来源调用；外观读取失败使用不透明回退。独立原生透明窗口会分别应用平台材质（macOS Liquid Glass 或 Vibrancy、Windows Mica），失败时回退实色，系统/手动主题与表面设置随保存和窗口聚焦刷新。减少透明度及增强对比度使用实色。macOS 菜单栏采用系统单色勾选模板，其余平台保留应用图标。

## 验收与未覆盖

- 核心注册策略 Rust 4 项：默认不注册、重复保存、重绑/关闭、键冲突/持久化与注销失败回滚、组合限制。以假注册器执行，不占用真系统按键。
- `node tests/quick-entry.mjs`：真实 Chromium 模拟 IPC 边界，540×112 与 320×108 宽窄窗口、明暗与原生外观枚举模拟、外观读取失败回退、DOM 聚焦、IME、Esc 不写、重复 Enter、写入后丢响应的同 ID 重试、隐藏失败不重复写入。此检查不是原生焦点验证。
- 合并前须检查正式 macOS/Windows CI。真机试用：从关闭状态开启，切到其他 App/桌面，验证组合键唤起后输入框立即可键入；切换至菜单栏/悬浮模式，验证只唤起快速窗；测试 IME 中文、Escape、系统关闭、实际新增后主窗回读、改键/禁用/退出，以及重启恢复已启用偏好。用另一个受控快捷键工具占用测试组合，确认新键登记失败不丢原键。验证系统预留的 Cmd+Space/Win+Space 不受影响。原生焦点、真实键冲突及系统热键送达目前未在 Mac/Win 真机验证；还需真机核对 Liquid Glass、旧版 macOS Vibrancy、Windows Mica、手动/系统主题、辅助功能减少透明度与系统菜单栏模板图标。
