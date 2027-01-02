# 桌面 CI 与发版流程

运行 `node scripts/ci-release.mjs version` 检查四处版本是否一致。公开版本和安装包以 [GitHub Releases](https://github.com/xjccc/todo-list/releases) 为准。

## 在网页上准备发行版

1. 等待目标版本合并到 `main`，确认该提交的 **Desktop CI** 推送检查成功。首次使用前按下文核对签名环境、版本保护和仓库开关。
2. 打开 [Actions → Prepare desktop release](https://github.com/xjccc/todo-list/actions/workflows/release.yml)，选择 **Run workflow** 和 `main`。输入仓库当前版本，例如 `0.6.0` 或 `v0.6.0`。不需要填写 SHA、先建标签或预先创建 Release。
3. 默认选 `all` 和 `draft`。提交后按现有环境规则审批。成功后从运行摘要进入 [Releases](https://github.com/xjccc/todo-list/releases) 核对草稿，完成所选平台的真机安装和升级验收，再手动公开。

| 模式 | 平台 | 结果 |
| --- | --- | --- |
| `draft` | `all` | 双端稳定版草稿，含 Mac 通用 DMG、Windows x64 EXE/MSI 与完整更新清单，共 9 个文件 |
| `draft` | `macos` | 仅 Mac 稳定版草稿，含两种 Mac 架构的更新清单，共 5 个文件。与双端共用稳定标签，准备同版本双端时请直接选 `all` |
| `draft` | `windows` | 手动下载的预发布草稿，独立使用 `vX.Y.Z-windows`，含 EXE/MSI、两份签名及 SHA-256 清单，公开时保留预发布标记 |
| `internal` | 任一 | 按所选平台生成 7 天内测包，在运行的 Artifacts 下载。只读复用日常 CI，不进入签名环境，不建标签或草稿 |

客户端要求稳定更新清单包含 Mac 通用包。单独的 Windows 预发布不生成 `latest.json`，也不占用双端稳定标签。若已安装同版本 Windows 预览包，正式版需手动覆盖安装。同版本 Mac 仅需公证验收时，可选下文独立的 Mac 验收入口并保持草稿选项关闭。

网页草稿要求发起人及重跑人都是仓库管理员。每次使用触发时的提交，审批后与写入前重新校验远端主线、标签及最新主线 CI。签名任务没有仓库写权限，只有最后的草稿任务可以写入。它与独立的 Mac 草稿入口串行，检查是否已有草稿或公开版本，校验同次运行的文件并回读远端状态、提交、文件名、大小和 SHA-256。全部匹配后，用本次工作流的 `GITHUB_TOKEN` 补建尚不存在的标签并核对指向，不会再触发一次标签构建。

**遇到失败时**，先看 [Releases](https://github.com/xjccc/todo-list/releases) 和 [Tags](https://github.com/xjccc/todo-list/tags)。未写入任何草稿或标签且主线未前移时，修复原因后用 **Re-run all jobs**。主线已前移则从新提交重新发起。若已写入部分文件、出现同名标签或规则拒绝创建标签，保留现场并核对草稿与提交，不自动覆盖或公开，不放宽仓库保护。已有版本需修改内容时使用新版本号。

## 日常 CI

- 在 **Actions → Desktop CI → Run workflow** 选择开发分支，可指定 `macos`（Apple Silicon）或 `windows` 内测，默认 `all`。单端运行仍执行版本、契约、迁移、格式、前端与所选平台的全部检查。直接运行 `main` 请保留 `all`。正式检查和发布流程不受这个选项影响。
- 普通 Draft PR 的打开/同步事件只形成跳过的检查；转 Ready、非草稿同步/重开、合并到 main 后运行正式检查。转回 Draft 会取消同 PR 在途检查。手动检查与主线推送分别排队，互不取消。不用 `pull_request_target`，不接触发布凭据、没有 repo 写权限。
- Ubuntu 先检查四处版本、CI 和发版契约，再用固定版本的 Rust 执行一次 `cargo fmt --check`。通过后，Ubuntu 前端构建与 Chromium 交互回归、macOS Apple Silicon 和 Windows x64 原生测试与打包并行运行。三端均冻结 pnpm 依赖，原生测试使用 `--locked --release` 和各自的目标架构，打包也保留 `--locked`。浏览器用合成 IPC，不调用第三方 AI。
- 仅当 PR 合并提交的两个父提交与事件中的基线、分支提交完全一致，且只编辑了 [清单](../scripts/desktop-ci-scope.mjs) 内已有的 Markdown 指南时，才可只检查版本和契约。新增、删除、改名、链接、二进制、发版说明、其他路径、无法核实的差异，以及 main 推送和手动运行均不会进入仅文档检查。
- 日常原生任务按平台、目标架构、Rust 环境与 Cargo 依赖缓存下载和编译结果。仅 main 推送中成功的对应平台任务可保存缓存。PR 与手动任务只读取，未命中时照常编译。签名流程独立构建，不读取日常 CI 的 Cargo 缓存或试用包。
- macOS 和 Windows 各给 Cargo 缓存恢复 3 分钟。Runner 判定步骤失败（含超时）或工具未返回有效结果时，隔离可能未解压完的 `src-tauri/target`，切换到空的 `CARGO_HOME`，再执行原有测试、打包和产物校验。这次构建不回写缓存。隔离失败会停止构建。整个原生任务仍限时 40 分钟，取消任务不会触发重试。
- Actions 摘要列出各平台的恢复耗时与结果。`exact hit` 表示完整命中。`no exact hit` 可能是部分命中、未命中，或工具仅以警告报告的下载、解压异常。这些情况保留可用缓存，继续执行完整检查。摘要按耗时标注失败时是否达到超时阈值，实际原因以恢复日志为准。
- 在 GitHub **Actions → Desktop CI** 进入成功运行，下载 Artifacts。Mac 为 arm64 DMG（ad-hoc 签名、**未公证**）；Windows 为 x64 NSIS EXE 和 MSI（**未签名**）。名称明确含 INTERNAL-TEST 和认证状态，包含各自 SHA-256，不作为正式公开版。测试产物保留 7 天。Main 合并后可自动取得本次内部验收包；无 tag 就没有正式发布。
- 主分支保护可选稳定检查 **Desktop verification complete**。预检必须成功，全量方案要求前端和双端原生都成功，只有已核实的纯指南 PR 才接受两组跳过。无法识别的计划一律失败。手动运行 Desktop CI 用于明确选择分支的验证，不会发布。

正式发版和仅 Mac 签名验收都会在预检、审批后以及写入发布草稿前重新核对同一提交的主线 CI。查询缺页、运行 ID 重复、时间格式异常或最新运行未成功都会阻止继续。并行验证时，单个平台的内部包可能先于其他任务完成，请以整次验证通过为准。

## 仅 Mac 正式签名验收与可选发布草稿（默认不发布）

如需先验证 Mac 的 Developer ID 签名和公证而暂不需要正式 Windows 安装包，使用独立 **Verify signed Mac installer** 手动工作流。默认仅生成验收包，不需要创建版本 tag；显式勾选 `prepare_release_draft` 可准备仅 Mac 的 GitHub Release 草稿。

1. 管理员先配置受保护的 `desktop-mac-signing` environment，分支规则只允许 `main`，并配置必要的 required reviewers（如方案支持）。双平台发布复用同一环境，另外仅允许经批准的具体 release tag（见下节）；Mac-only 工作流本身仍严格要求 `refs/heads/main`。若仅有一位管理员，禁止 self-review 会导致无法审批，不应强制启用该设置。确认保护真实生效后，再仅在该受保护 environment 中配置下文 macOS 三项代码签名 secret 和一套完整公证认证凭据，以及匹配的 `TAURI_SIGNING_PRIVATE_KEY`、可选密码 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`；不要将这些凭据配置成仓库级 secret，也不要依赖自动创建的无保护 environment。可信更新公钥仍使用 repo `DESKTOP_UPDATER_PUBLIC_KEY`，不要生成临时替代密钥或关闭验签。确认保护和凭据全部就绪后才将 repo Variable `DESKTOP_MAC_SIGNING_ENABLED` 设为 `true`；本路径不启用正式双平台 `DESKTOP_RELEASE_ENABLED`。
2. 管理员在最新 `main` 上选择 **Run workflow**，填写当时完整 40 位十六进制提交 SHA。工作流在进入签名环境前核对当前主线，并要求该 SHA 最新匹配的 main push **Desktop CI** 已完成且通过（未找到、失败、跳过、进行中或查询失败均停止）；环境审批后再次核实当前主线及对应 CI 结果。SHA、分支、配置或测试不满足即停止。密钥仅供获批的受保护签名路径使用，普通 PR/CI 不读。
3. 复用正式 Mac 脚本进行 Developer ID Application 签名、公证、实际 DMG 内 app 签名及双架构、更新包签名/版本校验；上传 `MAC-SIGNED-VERIFICATION-*` 的公证 DMG 与对应 SHA-256，保留 14 天。它是从 Actions 下载用于 Intel/Apple Silicon 真机安装的签名候选，不是公开 Release，也不表示已完成真机验收。
4. 默认不勾选 `prepare_release_draft`：只走上述验收路径，不生成 `latest.json`、不创建 tag 或 GitHub Release、不上传更新包。两种模式都不执行 Windows 签名、不启用 `DESKTOP_RELEASE_ENABLED`、不变更正式双平台发布门禁；原内部试用包不会因此自动启用 updater。
5. 明确要准备仅 Mac 正式发布时，勾选 `prepare_release_draft`：签名前核验四处版本、release notes、没有现有同版本 tag 和可见的 release；签名成功后另上传同一 workflow run/attempt 的公证 DMG、通用更新包、签名和对应 SHA-256（`MAC-SIGNED-RELEASE-*`）。后置任务只从该精确 artifact 读取，重新核对签名文件集合与哈希，生成仅含 `darwin-aarch64`、`darwin-x86_64` 的 `latest.json` 和 `SHA256SUMS.txt`。不纳入或声称支持 Windows 更新。
6. 只有上述显式选中的后置任务有 repository contents 写权限；不接触签名私钥。它再次检查当前 main 仍是构建 SHA，拒绝任何现有同版本 tag/release（包括此时有写权限可见的私有草稿），建立指向确切 SHA 的 GitHub Release **草稿**并回读 REST release ID、目标提交、草稿状态及全部 5 个资产的名称、大小和 SHA-256。只有资产收据完整才允许创建尚不存在的同版本 tag；使用 workflow 的 `GITHUB_TOKEN` 创建该 tag，不触发独立的双平台 push-tag 签名工作流。已有 tag 不允许重定向或覆盖，且在退出前核对它仍指向构建 SHA。遇到上传、分支、tag、保护规则、收据或审批失败应停止，不得将不完整草稿作为已发布版本；重跑应使用 **Re-run all jobs**，而已存在草稿不重复覆盖。
7. 工作流成功仅表明正式签名的 Mac-only Release 草稿和签名资产准备完成。管理员在 **GitHub Releases** 草稿中核对版本及提交，再使用对应公证 DMG 做真机验收：使用合成任务和测试凭据（不要调用计费 API）验证安装、A01–A10、离线数据、系统主题/窗口材质、Spotlight 唤起与输入法、菜单栏、钥匙串可读/未知状态和覆盖升级的数据保留。已有内部 0.1 安装应先备份，再验证替换安装 0.2 后任务、偏好和测试密钥状态；不要把仅干净安装当成升级验收。确认通过且 tag 和全部资产与收据一致，管理员才可点击 **Publish release**。公开前不能宣称实际应用内更新已验证；公开后核验 GitHub Release/manifest 下载端点和对应签名资产，真实安装升级仍以设备证据为准。

## macOS 公证认证配置（推荐独立 API Key）

代码签名证书、证书密码和 `Developer ID Application` 身份与 Apple 公证认证是两件事；更换公证认证不要求轮换现有签名证书或 Tauri 更新密钥。对于自动化公证，推荐 [Tauri 文档](https://v2.tauri.app/distribute/sign/macos/#notarization) 所述的 **App Store Connect Team API Key**（Developer 权限即可）：

1. 由账号所有者或有权限的管理员在 [App Store Connect](https://appstoreconnect.apple.com/) 的 **Users and Access → Integrations → App Store Connect API → Team Keys** 创建专用 Team Key，权限选择 Developer。记录 Issuer ID 和 Key ID，并在可信本机下载 `AuthKey_<KeyID>.p8`。Issuer ID 不是 Apple Team ID；不要选择 Individual Key。`.p8` 是私钥，通常只能下载一次，妥善保管，不提交 Git、不发聊天或日志。
2. 在 GitHub **Settings → Environments → desktop-mac-signing → Environment secrets** 中配置 `APPLE_API_ISSUER`（Issuer ID）、`APPLE_API_KEY`（Key ID，不是私钥）、`APPLE_API_KEY_P8`（`.p8` 原始完整文本，保留 PEM 头尾与换行，不是路径或 Base64）。也可在可信本机已有 GitHub CLI 登录时使用以下命令（前两条按提示输入，第三条通过输入重定向读取私钥，不打印其内容）：

   ```sh
   gh secret set APPLE_API_ISSUER --repo xjccc/todo-list --env desktop-mac-signing
   gh secret set APPLE_API_KEY --repo xjccc/todo-list --env desktop-mac-signing
   gh secret set APPLE_API_KEY_P8 --repo xjccc/todo-list --env desktop-mac-signing < '/可信本地路径/AuthKey_<KeyID>.p8'
   ```

3. 三项必须完整配置。任何一项已填写但三项不齐即停止；完整 API Key 优先，即使旧 Apple ID 凭据仍然存在也不会混用或回退。只有三项均未设置时，才使用旧的 `APPLE_ID`、`APPLE_PASSWORD`（App 专用密码）、`APPLE_TEAM_ID` 完整三项。Apple 拒绝公证时流程停止，不自动重新尝试旧账号，不改为未公证发布。
4. 仅受保护 Mac 签名步骤将原始 `.p8` 写入 runner 临时私有目录（权限 `0600`，检查可解析），传递 Tauri 需要的 `APPLE_API_KEY_PATH`；不需用户配置该路径，不写入 `GITHUB_ENV`。完成准备后即移除子进程环境中的原始私钥和未选择的旧凭据。外层 DMG 也使用相同认证，必须提交并获 Apple Accepted，然后验证公证票据及签名；临时文件随打包退出（失败或取消也执行清理），不进入任何打包产物或 artifact。正式双平台流程复用同一受保护的 `desktop-mac-signing` environment，无需重复登记已配置的公证凭据、签名证书或 Tauri 私钥；不得导出或转移其值。

## 正式发版（管理员操作）
1. 在 GitHub 仓库设置 **Environments → desktop-mac-signing**，复用经过验收的签名环境及其现有凭据。保留现有 required reviewers、禁止绕过审批等保护与 `main` 分支规则；网页入口仅用 `main`。使用原有 tag 推送入口时，才额外允许批准的精确 tag。保护 tag 的创建、改写和删除，提前确认规则允许获批流程在核验通过后创建对应标签。长期使用 `v*` 规则前需确保对应 tag ruleset 持续保护版本 tag。不可把任意 tag 或分支作品送入签名环境：tag workflow 的定义本身来自 tag 指向的提交，脚本预检不能替代 tag 保护及管理员审查。普通 PR/CI 不取任何这些凭据。未配置环境保护时 GitHub 可能创建普通 environment，因此**请在启用前真实设置保护**。
2. 由管理员核对同一环境现有下列签名材料；已配置且可用的凭据原样复用，仅补真正缺失项。不要写入仓库或聊天；不要把系统密码、API key 或证书作为普通 CI 日志。Mac 和 Windows 获批签名 job 共用该 environment 的 secrets context，须继续审查其 workflow；Apple 凭据仅在 Mac 专属步骤显式传入，默认 unsigned Windows 仅使用 Tauri 更新签名，不接收 Apple 或 Windows Authenticode 凭据。
   - macOS：`APPLE_CERTIFICATE`（Developer ID Application 的 .p12 base64）、`APPLE_CERTIFICATE_PASSWORD`、`APPLE_SIGNING_IDENTITY`（完整 Developer ID Application 身份）；公证认证按上节配置完整 API Key 三项（推荐），或仅在 API Key 三项均未设置时使用 `APPLE_ID`、`APPLE_PASSWORD`（Apple 专用密码，不是普通 Apple ID 密码）、`APPLE_TEAM_ID`。App 签名与外层 DMG 都必须验证；DMG 提交 Apple 公证并 staple，解挂前验证安装包内部 app 签名、公证票据和 Intel/arm64 双架构。
   - Windows：repo Variable `DESKTOP_WINDOWS_SIGNING_MODE` 可选择 `unsigned`（未配置时的明确默认策略）或 `signed`（需配置证书）。流程在 preflight 固定模式，拒绝其他值，不以签名失败或缺少证书为由自动降级。`unsigned` 不读取 Windows 证书秘密，生成名称含 `-unsigned` 的正式 EXE/MSI，并用系统签名查询、解包和唯一主 exe 确认安装器及内含应用均未签名；仍完整验证 Tauri 更新签名和 SHA-256。Windows 可能显示 SmartScreen 或未知发布者警告，部分系统或组织策略可能直接阻止安装。选择 `signed` 时才配置 `WINDOWS_CERTIFICATE`（受信任可导出的代码签名 .pfx base64）、`WINDOWS_CERTIFICATE_PASSWORD`；设置 environment variable `WINDOWS_TIMESTAMP_URL` 为该证书供应商支持的 RFC3161 时间戳地址。NSIS 和 MSI、以及各自实际内含主 exe 的 Authenticode 签名均须可信且带时间戳（用 7-Zip 和 MSI 管理提取验证，不安装/启动应用）。采用硬件安全密钥/云签名的 Windows 证书无法导出 PFX 时，请先另行接入其批准的签名服务；不可当作已签名。
   - Tauri 更新验签：repo Variables 设置 `DESKTOP_UPDATER_PUBLIC_KEY`（真实公钥内容），受保护的 desktop-mac-signing environment secrets 配置与其匹配的 `TAURI_SIGNING_PRIVATE_KEY`；如有密码配 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。密钥由管理员按官方 Tauri signer 在自己的可信设备生成和保管，私钥不要进入 git、日志或聊天。缺少公钥或密钥即停止正式构建。不受保护的 PR 不读取任何私钥。
   - 在 repo Variables 配置 `DESKTOP_RELEASE_ENABLED=true`，只有所选平台需要的签名材料和审批保护就绪时才开启。各平台都要求 Tauri 签名，Mac 还需签名公证，Windows Authenticode 仅在 `signed` 时需要。缺少该策略要求的材料时，tag 流程会失败，**不会产生正式 Release**。可继续用日常 CI 内部包做验收。
3. 新版本同步修改 `package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml` 的 package.version，并由 Cargo 更新锁文件里的本项目版本；同时新增该版本的 `docs/release-notes/vX.Y.Z.md`（首行 `# vX.Y.Z`，可加 ` · 标题`，正文不能为空）。不接受不一致或 prerelease/带前导零的 tag。执行 `node scripts/ci-release.mjs version vX.Y.Z` 和 CI。经代码审查合并，确认 main 的正式检查全部通过后，从网页发起，或在当前 main 提交推送唯一稳定 tag。两种方式只选一种。
4. 兼容原有双端入口。管理员手动推送稳定 tag 也会启动 **Prepare desktop release**。核对 tag 指向当前 main、四处版本一致、无既有 release，并核实该 SHA 最新一次 main 推送的 **Desktop CI** 已成功。环境审批后、读取签名配置前再次核对远端 main、tag 和 CI 结果。引用漂移、结果缺失、未通过、尚在运行或查询失败均停止。发布仍独立执行前端和双平台原生检查，再用受保护环境的凭据构建 Mac universal 安装包及 Windows x64 EXE/MSI；Windows 默认 `unsigned`，只使用更新签名配置，不传 `--no-sign`（该参数会禁用 Tauri 更新签名）；明确选择 `signed` 时仍要求 Windows Authenticode 签名。签名/公证有失败直接停止，无 unsigned fallback。只有通过精确安装包、更新包、签名、清单及 SHA-256 校验的后置 job 拥有 release 写权限；草稿写入前再次核对被冻结的远端 main 和 tag，不接受已漂移的构建，然后创建 **GitHub Release 草稿**，不会自动公开、不会覆盖已有 tag/release，也不发布到商店。创建后回读确认 tag、草稿状态和资产名/大小（unsigned 双端策略必须完整匹配远端 SHA-256；传统 signed 策略保持原有可用时校验）；若上传中断，可能存在未完成的私有草稿，不得将失败当作发布成功。
5. 管理员在对应的 Mac Intel/Apple Silicon 和 Windows x64 实机安装、验证升级及存量数据、自启动、菜单栏/托盘/钥匙串、离线清单及可选 AI 后，自行按 **Publish release** 公开。重跑需选择 **Re-run all jobs**（同一 workflow attempt 的签名包，不混用失败前的历史文件）；已出现 release 草稿时不重复覆盖，检查现有草稿，确需修订应使用新版本/tag。更换签名证书前亦需梳理升级验证。

## 本地验证与限制

- `node --test tests/online-release.test.mjs tests/windows-draft.test.mjs` 覆盖平台选择、管理员权限、主线前移、重复版本、模拟上传回执、标签创建及预发布隔离。使用临时 Git 仓库和模拟 GitHub API，不能替代线上权限与签名验收。

- `node --test tests/ci.test.mjs` 使用临时 Git 仓库、真实汇总命令及模拟 GitHub 响应检查分流、失败处理与签名前主线结果。需安装 Bash、Git 和 jq。
- `node --test tests/release.test.mjs`：使用模拟文件检查版本/tag、缺少/重复/空包、文件名、checksum、拒绝 signed/unsigned/CI 混用、缺少更新签名和篡改；公证认证测试只使用临时生成的测试私钥和模拟命令，检查认证选择、部分配置拒绝、权限、错误不回退及失败清理（需 Bash/openssl）。不能把 fixture 当作实际安装包，也不能证明 Apple 已接受公证。
- `bash -n scripts/macos-notarization-auth.sh` 和 `bash -n scripts/package-macos-release.sh`：shell 静态语法；PowerShell 脚本需在 Windows runner 验证。GitHub Actions yaml 静态检查不能替代 GitHub hosted workflow。
- 本次未配置任何 secret、未跑 GitHub Actions、未打包 Mac/Windows 原生安装包、未调用 Apple/Windows 签名服务、未创建 tag 或 Release。
- 官方资料：[Tauri GitHub pipeline](https://v2.tauri.app/distribute/pipelines/github/)，[macOS 签名/公证](https://v2.tauri.app/distribute/sign/macos/)，[Windows Authenticode](https://v2.tauri.app/distribute/sign/windows/)，[GitHub runner labels](https://docs.github.com/en/actions/reference/runners/github-hosted-runners/)，[GitHub environments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)。

## 应用内更新

设置 → 关于可查看当前版本，手动检查更新；可选的启动后台检查默认关闭，不会自动下载或安装。只从固定 GitHub Release 地址读取 latest.json，限正式稳定版本与受支持安装类型。确认下载后按 Tauri 官方 minisign 机制验证包与签名绑定版本；需再确认备份、安装并重启，校验失败、取消或备份失败均不安装。

双端正式构建生成 Mac 通用 app.tar.gz 与签名、Windows NSIS EXE/MSI 与各自签名，以及 DMG、latest.json、SHA256SUMS。双平台清单包括真实的 Intel/Apple Silicon 和 Windows x64 NSIS/MSI 条目；新客户端同时识别一致的两个 `-signed` 或两个 `-unsigned` Windows 地址，不接受混用。旧 v0.4.0 客户端严格要求 `-signed` 地址，即使 Mac 也会拒绝新版 unsigned 双端清单；首次跨越该版本需先备份数据，手动下载对应的新安装包一次，再按设备实际验证后续应用内更新。不得通过给未签名安装包伪造 `-signed` 名称来兼容旧客户端。仅 Mac 草稿使用独立校验契约，只包括两个 Darwin 条目。没有匹配平台的安装不应下载其它平台包。清单仅可在 GitHub 公开稳定 Release 后被发现；草稿不会被自动更新发现。更新公钥在构建时固化，未设置可信公钥的内部包明确停用应用内更新；第一次启用请手动安装启用可信 Tauri 更新签名的正式安装包。正式发行说明使用逐版本 Markdown（[索引](release-notes.md)）：签名前验证对应提交中的版本文件，创建草稿时再次校验，并通过 `node scripts/ci-release.mjs body vX.Y.Z macos/desktop/desktop-unsigned <40位提交SHA>` 自动拼接实际平台安装说明与构建提交，再使用 `gh release create --notes-file`。不回退到旧的聚合说明；历史版本说明只描述当时构建，后续功能必须使用新版本说明。不要从网络清单导入公钥或轮换信任根。

升级在 SQLite 同一写入门禁下创建独立、经 quick_check 验证的完整数据库备份并同步写盘，新事务暂停；退出后再恢复正常操作。备份位于应用数据目录的 pre-update-backups 子目录（macOS 通常 ~/Library/Application Support/wang.xjccc.todolist，Windows 通常 %APPDATA%\wang.xjccc.todolist）。凭据留在系统钥匙串/凭据管理器，不进入备份。若需恢复，先完全退出应用、保留当前数据库及伴随文件，核验备份可读性，由管理员使用相应版本进行恢复；不要直接覆盖运行中数据库。操作系统强制杀死进程不属于安全恢复承诺。

本地合成验证不代表真实发布或真机安装升级结果；浏览器及 Rust 回归使用合成数据、合成 IPC 与公开上游验签测试向量。

## 桌面升级验收

在 Actions 的 **Desktop Upgrade Verification** 选择目标版本、可选旧版、平台和样本规模。使用已公开的稳定版本，版本号可带 v。未指定旧版时，分别选择各平台比目标版本低的最高稳定版。Mac 单端正式发布只验 Mac。Windows 独立预发布只走发布前覆盖验收。大样本为 10,000 项，默认用 6 项覆盖同名、中文、Emoji、长标题、截止时间、优先级和完成状态。

| 模式 | 验收内容 |
| --- | --- |
| fresh | 真正安装目标版本，启动并检查空库 |
| overlay | 安装旧版，用存量数据启动并校验，退出后覆盖安装新版并显式启动 |
| live | 从旧版设置进入真实的更新、下载、备份和安装流程，等待旧进程退出及新进程自动出现，核验备份和迁移 |
| all | 各模式在独立的临时机器上运行，双平台共 12 个用例 |

正式打包的两种入口都在签名作业结束后复用同次运行、同次尝试的产物，在独立的只读作业里跑 overlay。任一平台失败就不能创建草稿。人工公开稳定版后由 published 事件执行 live。该阶段失败会保留失败日志并要求人工处理，不能阻止已经完成的公开，也不会自动撤回或重发。live 和 all 只适用于当前 Latest，因正式客户端使用固定的公开更新地址。旧版必须支持该清单，首次跨过 0.4.0 请使用 overlay。无需在 PR 或主线推送时重复安装，普通 CI 只跑本地脚本测试。

Windows 0.5.0 和 0.6.0 在 WebView2 启动时可能先访问尚未注册的数据库。用这两个版本作为升级起点时，先在空目录按历史建表语句和对应版本迁移构造存量库，再启动原版客户端。其它版本和 Mac 由原版客户端首次启动建库。全新安装始终使用空目录。

只有 Windows EXE 和 MSI 从 0.6.0 升到 0.6.1 时，允许在覆盖或应用内更新前恢复旧版启动。必须同时确认旧进程退出码为 `0xC0000409`、当前启动日志完整行匹配 `state() called before manage() for todo_list::database::Database`，且旧版界面检查失败。每次崩溃都在 Actions 和摘要中记录警告，重新核对安装版本、无残留进程及原数据库完整性与样本，保留同一份安装和数据。含首次最多启动 4 次，必须实际打开 0.6.0 界面才能继续。

旧版启动超时、其他错误、核对不通过或次数用尽均立即失败。新版首次打开、自动重启及二次打开均不重试，禁止手动补启动冒充自动重启。自动重启失败时也会尝试独立还原已经生成的备份。

每个作业在 Actions 摘要记录检查点。Mac 验证两个处理器架构，Windows 分开验证 NSIS 和 MSI，按实际安装来源和进程版本确认结果。无法取得桌面控件或观察自动重启必须报错，不能以手动启动代替。检查现库以及应用自动生成的升级备份，还原到独立 SQLite 后比对测试行，另做 SQL 增改、完成、删除以及应用再次启动检查。只使用临时托管机生成的模拟数据，不传入签名密钥、不上传数据库。托管机无法覆盖用户电脑的权限、系统信誉提示或个人凭据。人工作业和应急恢复流程仍适用。
