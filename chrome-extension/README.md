# 待办清单 · 后台网页与手动预填

Mac 和 Windows 的桌面端可生成 Chrome 后台网页扩展。它使用当前 Chrome 普通配置已有的登录会话，在单独的后台标签组中工作。第一次访问每个网站需要授权。输入 `/浏览器` 开始，[查看指令、接管与隔离验证](../docs/automation.md#chrome-后台网页)。无需安装 Playwright。Edge 和 QQ 浏览器暂时只提供手动预填与连接检测。

桌面端的「打开网页」可以单独使用。macOS 按应用标识请求 Google Chrome 打开链接，Windows 在 Chrome 的标准系统和用户安装目录查找程序。请求成功只表示已经交给 Chrome 处理，无法保证打开了指定用户配置或网页已加载。请检查 Chrome 当前账号。

「Chrome 预填表单」生成一份可复制的预填数据。扩展只在你打开它并确认时填写一个空白文本框，不点击提交按钮。网站自身可能在收到输入后自动保存。

## 从桌面应用安装

在 Mac 或 Windows 主窗口打开「执行中心 → 连接 → 浏览器扩展」。桌面端检查常用安装目录，默认优先显示检测到的 Chrome。可以改选 Edge 或 QQ 浏览器，不会修改系统默认浏览器或云效连接。只在点击「去安装」时准备本机文件、请求打开所选浏览器并显示文件夹。浏览器装在其他位置时，可自行打开对应浏览器。无需下载其他浏览器，也无需从商店搜索插件。

| 浏览器 | 首次安装 |
| --- | --- |
| Chrome | 复制管理地址，在地址栏粘贴 `chrome://extensions/`，开启「开发者模式」，将 **TodoList.zip** 拖入页面。如果没有导入，请点「加载已解压的扩展程序」，选择旁边的 **TodoList** 文件夹。 |
| Edge | 若未自动进入管理页，在地址栏粘贴 `edge://extensions/`，开启「开发人员模式」，点「加载解压缩的扩展」，选择 **TodoList** 文件夹。 |
| QQ 浏览器 | Mac 进入「菜单 → 扩展程序」，Windows 进入「菜单 → 插件中心 → 管理扩展程序」。将 **TodoList.crx** 拖入应用中心并按提示确认。若该版本提供开发者模式，也可以加载旁边的 **TodoList** 文件夹。 |

先确认当前浏览器配置和扩展权限，再完成安装。每个配置只选一种安装方式。启用扩展后将「待办清单 · 后台网页操作」固定到 Chrome 工具栏。请保留安装目录，尤其是通过文件夹加载时。受管理设备如果限制开发者模式或本地扩展，请遵守组织策略。

Chrome 的[外部安装限制](https://developer.chrome.com/docs/extensions/how-to/distribute/install-extensions)不允许在普通 Mac、Windows 上用本地 CRX 完成一键外部安装。Chromium 的[拖放处理](https://github.com/chromium/chromium/blob/main/chrome/browser/resources/extensions/drag_and_drop_handler.ts)和[ZIP 安装逻辑](https://github.com/chromium/chromium/blob/main/chrome/browser/extensions/api/developer_private/developer_private_functions.cc)提供了手动导入路径。Chrome 过滤来自外部的内部地址，所以「打开浏览器」不保证进入管理页。另见 [Chrome 开发者模式](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world)、[Edge 本地加载](https://learn.microsoft.com/microsoft-edge/extensions/getting-started/extension-sideloading)、[QQ 浏览器 Mac 说明](https://browser.qq.com/mac/article_detail/5/6/1213)和 [Windows 说明](https://browser.qq.com/mobile/article_detail/3/2/360)。

## 连接、升级和移除

- 「等待连接」表示已准备文件。安装和浏览器启动时会尝试连接。Chrome 空闲时约每 30 秒检查一次，点击扩展可唤醒检查，其他浏览器约每分钟报告一次版本。收到有效回执后显示「最近在线」。超过 95 秒未收到新回执会恢复等待。休眠会影响报告时间。
- 每个安装包只供这台设备使用，请勿分享。桌面端在本机应用数据目录的 `browser-extensions` 下保存配置。QQ 安装包在本机签名，签名私钥保存在安装文件夹之外。只在准备后启用本机回环端口，重启时恢复。定时回执包含版本、时间和认证信息，不读取网页、Cookie、剪贴板或待办内容，不能执行外部命令。
- Chrome 连接版 1.1.0 还使用 `storage`、`tabGroups` 和可选的 HTTPS 站点权限。首次连接会绑定这个配置的随机标识，重新配对会使旧审批失效。请只在自己选定的 Chrome 配置中安装，妥善保护本机安装文件和配对信息。更换配置或重装后提示配置不匹配时，请先断开，再重新准备和加载。若首次授权后弹窗关闭，请再点扩展图标核对权限状态。
- 使用「Chrome 后台网页」时，确认的步骤和回执通过经过认证和加密的本机通道传输。Chrome 自行携带网站登录态，扩展不导出 Cookie。原始页面摘录及操作内容可能保存在桌面执行记录中。仅开启手动预填或连接检测不会自动读取网页。
- 在线只说明对应安装包最近有响应。它不证明网页账号、站点授权或具体浏览器配置。请勿把同一个安装包导入其他浏览器。旧的「Chrome 预填表单」仍由你在当前标签页手动确认，不能通过连接状态自动提交表单。云效、飞书原有浏览器和 API 设置保持独立。
- 从 1.0.0 更新到 1.1.0 或恢复失败时点「重新准备」。文件夹方式在管理页重新加载。ZIP 或 CRX 方式请按浏览器提示重新导入新包。若当前版本禁止覆盖，请先移除旧扩展。重新准备不会自动更新浏览器中已安装的副本。
- 「断开连接」会关闭桌面端监听并取消开机恢复。要停止扩展定时尝试连接，还需在浏览器中停用或移除扩展。再次配对请重新准备并重新导入或加载。
- 只需离线手动预填时，开发人员也可直接加载仓库的 `chrome-extension` 目录。源码版只用 `activeTab` 和 `scripting`，不会显示最近在线。由桌面端准备的连接版额外使用 `alarms` 和 `127.0.0.1` 权限，连接目标限制在生成时指定的本机端口。

## 以预填周报为例

1. 在桌面清单给待办添加「Chrome 预填表单」。填入登录后的完整 HTTPS 网址、周报文本框的 HTML `name` 或 `id`（例如 `summary`）和正文。可用 Chrome 的「检查」查看字段属性。不要填写带密钥、凭据或临时令牌的链接。
2. 在执行中心确认并复制生成的完整预填数据。可在同一规则中先加「打开网页」，也可以直接切换到现有周报标签。
3. 确认当前网页和账号正确，点扩展图标，粘贴数据。核对网址、字段和正文，再点「确认预填」。检查网页结果，并自行决定是否提交。

目标网址必须和当前标签页完全匹配，包括查询参数和 `#` 后面的部分。字段必须是主页面中唯一匹配的可见、可编辑、空白的普通单行输入框或多行文本框。字段名为 1–128 个字符，不含空白。正文上限 2000 个字符，仍须满足网站长度限制。暂不支持富文本、嵌套页面、密码和验证码等字段。遇到页面改版、登录跳转或网页重置内容时，请核对后再试。

## 本地验证

在仓库根目录安装锁定的开发依赖。测试使用隔离目录、合成网页与模拟浏览器接口，不操作个人配置。Playwright 只用于测试。

- `cargo test --manifest-path src-tauri/Cargo.toml --locked browser_extension` 核对包内容、签名、异常配置、本机回执、重启和断开。
- `node --test chrome-extension/tests/connection.mjs` 核对版本报告和错误的端口配置。
- `node chrome-extension/tests/browser-task.mjs` 使用合成页面核对授权、接管、取消、读取、搜索、预填和受限点击。
- `node tests/browser-extension-ui.mjs` 和 `node chrome-extension/tests/prefill.mjs` 核对安装引导和网页预填。可用 `BROWSER_EXECUTABLE` 指定测试浏览器。

发布前在 Mac 和 Windows 分别验证 Chrome 拖入 ZIP、加载目录、Edge 加载目录、QQ 拖入 CRX。检查首次等待、安装后在线、重启恢复、停用后超时、断开后不再恢复，以及更新后可重新导入。使用模拟表单验证网址不符、非空或敏感字段不会被写入。最后移除测试扩展并断开连接。
