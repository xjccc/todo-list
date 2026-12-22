# 桌面 CI 与发版流程

目前四处版本统一为 **0.1.0**；本次只增加流程，不创建 tag、不触发签名或发布。

## 日常 CI
- 普通 Draft PR 的打开/同步事件只形成跳过的检查；转 Ready、非草稿同步/重开、合并到 main 后运行正式检查。转回 Draft 会取消同 PR 在途检查。不用 `pull_request_target`，不接触发布凭据、没有 repo 写权限。
- Ubuntu 运行冻结 pnpm lock 的安装、版本/产物契约单测、Vue 构建和 Chromium 交互验证；后者只用合成 IPC，不调用第三方 AI。随后 macOS Apple Silicon（macos-15）和 Windows x64（windows-2025）运行 pinned Rust 格式检查及 locked native test、Tauri 打包。所有 Rust build 都传递 `--locked`；使用 release profile 的原生 test 以复用该次打包编译产物，不额外跑 Intel PR runner。
- 在 GitHub **Actions → Desktop CI** 进入成功运行，下载 Artifacts。Mac 为 arm64 DMG（ad-hoc 签名、**未公证**）；Windows 为 x64 NSIS EXE 和 MSI（**未签名**）。名称明确含 INTERNAL-TEST 和认证状态，包含各自 SHA-256，不作为正式公开版。测试产物保留 7 天。Main 合并后可自动取得本次内部验收包；无 tag 就没有正式发布。
- 主分支保护可选稳定检查 **Desktop verification complete**（全部前置 job 成功才通过）。手动运行 Desktop CI 用于明确选择分支的验证，不会发布。

## 正式发版（管理员操作）
1. 在 GitHub 仓库设置 **Environments → desktop-release**，配置 required reviewers（如方案支持）、限制可部署的 tag（例如 `v*`），并保护版本 tag 防止改写。PR job 不取任何这些凭据。未配置环境保护时 GitHub 可能创建普通 environment，因此**请在启用前真实设置保护**。
2. 由管理员在环境配置下列签名材料，不要写入仓库或聊天；不要把系统密码、API key 或证书作为普通 CI 日志。
   - macOS：`APPLE_CERTIFICATE`（Developer ID Application 的 .p12 base64）、`APPLE_CERTIFICATE_PASSWORD`、`APPLE_SIGNING_IDENTITY`（完整 Developer ID Application 身份）、`APPLE_ID`、`APPLE_PASSWORD`（Apple 专用密码，不是普通 Apple ID 密码）、`APPLE_TEAM_ID`。App 签名与外层 DMG 都必须验证；DMG 提交 Apple 公证并 staple，解挂前验证安装包内部 app 签名、公证票据和 Intel/arm64 双架构。
   - Windows：`WINDOWS_CERTIFICATE`（受信任可导出的代码签名 .pfx base64）、`WINDOWS_CERTIFICATE_PASSWORD`；设置 environment variable `WINDOWS_TIMESTAMP_URL` 为该证书供应商支持的 RFC3161 时间戳地址。NSIS 和 MSI、以及各自实际内含主 exe 的 Authenticode 签名均须可信且带时间戳（用 7-Zip 和 MSI 管理提取验证，不安装/启动应用）。采用硬件安全密钥/云签名的 Windows 证书无法导出 PFX 时，请先另行接入其批准的签名服务；不可当作已签名。
   - 在 repo Variables 配置 `DESKTOP_RELEASE_ENABLED=true`，只有签名材料和审批保护就绪时才开启。没有签名设置时，tag 流程会失败，**不会产生正式 Release**。可继续用日常 CI 内部包做验收。
3. 新版本同步修改 `package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml` 的 package.version，并由 Cargo 更新锁文件里的本项目版本；同时更新必要 release notes。不接受不一致或 prerelease/带前导零的 tag。执行 `node scripts/ci-release.mjs version vX.Y.Z` 和 CI。经代码审查合并，确认 main 的正式检查全部通过后，**手动在 main 当前提交创建并推送唯一稳定 tag**（当前版本示例 `v0.1.0`，这不是本次指令）。
4. 手动推送版本 tag 才启动 **Prepare signed desktop release**。再次核对 tag 指向当时 main HEAD、四处版本、无既有 release，运行前端和双平台原生检查，再用受保护环境的凭据构建 Mac universal 安装包及 Windows x64 EXE/MSI；签名/公证有失败直接停止，无 unsigned fallback。只有通过三个精确产物及 SHA-256 校验的后置 job 拥有 release 写权限，创建 **GitHub Release 草稿**，不会自动公开、不会覆盖已有 tag/release，也不发布到商店。创建后回读确认 tag、草稿状态和资产名/大小（可用时校验远端 SHA-256）；若上传中断，可能存在未完成的私有草稿，不得将失败当作发布成功。
5. 管理员在 Mac Intel/Apple Silicon 和 Windows x64 实机安装、验证升级及存量数据、自启动、菜单栏/托盘/钥匙串、离线清单及可选 AI 后，自行按 **Publish release** 公开。重跑需选择 **Re-run all jobs**（同一 workflow attempt 的签名包，不混用失败前的历史文件）；已出现 release 草稿时不重复覆盖，检查现有草稿，确需修订应使用新版本/tag。更换签名证书前亦需梳理升级验证。

## 本地验证与限制
- `node --test tests/release.test.mjs`：使用模拟文件检查版本/tag、缺少/重复/空包、文件名、checksum、拒绝额外 unsigned 和篡改。不能把 fixture 当作实际安装包。
- `bash -n scripts/package-macos-release.sh`：shell 静态语法；PowerShell 脚本需在 Windows runner 验证。GitHub Actions yaml 静态检查不能替代 GitHub hosted workflow。
- 本次未配置任何 secret、未跑 GitHub Actions、未打包 Mac/Windows 原生安装包、未调用 Apple/Windows 签名服务、未创建 tag 或 Release。
- 官方资料：[Tauri GitHub pipeline](https://v2.tauri.app/distribute/pipelines/github/)，[macOS 签名/公证](https://v2.tauri.app/distribute/sign/macos/)，[Windows Authenticode](https://v2.tauri.app/distribute/sign/windows/)，[GitHub runner labels](https://docs.github.com/en/actions/reference/runners/github-hosted-runners/)，[GitHub environments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)。
