# Todo List 本地验证环境

进入目标仓库的独立工作目录；先确认目标提交 SHA。不要绕过系统权限修改连接的个人 Mac。下面是普通开发测试，不调用付费 AI、不接入真实签名材料、不创建 tag 或正式 Release。

## 1. 精确工具链与安装

当前 CI 固定 Node 24.24.0、pnpm 12.18.0、Playwright 1.66.1（锁文件中的 Chromium 对应修订）、Rust 1.100.1。新版本应以仓库 .github/actions/setup-node-pnpm/action.yml、.github/workflows/ci.yml、package.json、pnpm-lock.yaml 为准。

在具备正常网络与权限的专用开发环境按官方渠道安装 Node；安装并启用对应 pnpm，不使用错误版本的后备 pnpm：
```sh
corepack pnpm --version # 必须为 12.18.0
corepack pnpm install --frozen-lockfile
corepack pnpm exec playwright install chromium
rustup toolchain install 1.100.1 --profile minimal --component rustfmt
```

如需隔离缓存，可在专用测试工作目录内设置 COREPACK_HOME、PLAYWRIGHT_BROWSERS_PATH、RUSTUP_HOME、CARGO_HOME；不要把缓存提交 Git，也不要为了启用全局 shim 而改系统权限。临时目录在环境重置后可能消失，预检每次重新核实。

Linux 若缺 Chromium 动态库，使用管理员批准、匹配 Ubuntu CI 的测试机并执行 Playwright 官方 `install --with-deps chromium`；该命令可能安装系统库。不要通过绕过权限、关闭沙箱检查或替换签名来消除失败。检查实际浏览器启动，不仅检查可执行文件路径；系统 Chromium 只作为诊断备用，两个环境变量须一致：BROWSER_EXECUTABLE / TODO_CHROMIUM。

`bash scripts/local-test-preflight.sh` 不安装依赖、不请求网络或访问真实服务；它检查 CI 版本、Playwright 实际启动和 DOM smoke、Rust 工具链。为避免 Corepack 或 pnpm 包装脚本首次运行时自动下载，预检只执行已安装的 pnpm 12 原生二进制；如果 PATH 指向包装脚本，设置 TODO_TEST_PNPM 为直接二进制路径。非零退出意味着环境未就绪。即使为零也仅表示预检通过，不等于业务测试通过。

如果使用独立安装的官方工具链（不修改全局 PATH、Corepack shim 或 SDK），显式传入路径：
```sh
TODO_TEST_PNPM=/your/toolchain/pnpm-exe/pnpm \
TODO_TEST_RUST_BIN=/your/toolchain/rust-prefix/bin \
PLAYWRIGHT_BROWSERS_PATH=/your/toolchain/browsers \
bash scripts/local-test-preflight.sh
```
实际跑测试时需要同一套工具，例如在上述工具目录已安装的情况下：`export PATH="/your/toolchain/pnpm-exe:/your/toolchain/rust-prefix/bin:$PATH"`。随后使用 `pnpm --version`（必须为 12.18.0）和 `cargo --version`（必须为 1.100.1）重新确认；将下面的 `corepack pnpm` / `rustup run 1.100.1 cargo` 分别替换为同一 PATH 下的 `pnpm` / `cargo`。独立 Rust 安装应先比对官方 channel manifest 和各组件 SHA-256，不把目录名称当成版本证据。

## 2. 每次改动前后执行的无密钥门禁

```sh
node scripts/ci-release.mjs version
node --test tests/release.test.mjs
corepack pnpm build
corepack pnpm test:ui
rustup run 1.100.1 cargo fmt --manifest-path src-tauri/Cargo.toml --all -- --check
```

不要并行启动 browser.mjs 与 quick-entry.mjs，避免 Vite 端口/缓存干扰。观察两者完整通过和 ACL 结果；先到新功能的实际界面验证，不把 `--force` 当作修复 UI 的替代手段。每次运行前后比较 pnpm-lock.yaml / Cargo.lock；仅允许已计划的版本/依赖变更。

## 3. 平台专用的原生门禁

Mac Apple Silicon 原生机 / CI runner：
```sh
rustup target add --toolchain 1.100.1 aarch64-apple-darwin
rustup run 1.100.1 cargo test --manifest-path src-tauri/Cargo.toml --locked --release --target aarch64-apple-darwin
```

Windows x64 MSVC 原生机 / CI runner：
```sh
rustup target add --toolchain 1.100.1 x86_64-pc-windows-msvc
rustup run 1.100.1 cargo test --manifest-path src-tauri/Cargo.toml --locked --release --target x86_64-pc-windows-msvc
```

按原 .github/workflows/ci.yml 的无正式签名内部安装包路径验收。普通 Linux 环境只运行前端、源码静态检查、可隔离的纯 Rust 测试。可直接验证无原生依赖的状态门禁和几何算法（将二进制写进自己的临时目录）：
```sh
qa_tmp=$(mktemp -d "${TMPDIR:-/tmp}/todo-native-core.XXXXXX")
rustc --edition=2024 --test src-tauri/src/quick_entry_gate.rs -o "$qa_tmp/todo-quick-entry-gate-tests"
"$qa_tmp/todo-quick-entry-gate-tests"
rustc --edition=2024 --test src-tauri/src/geometry.rs -o "$qa_tmp/todo-geometry-tests"
"$qa_tmp/todo-geometry-tests"
rm -rf "$qa_tmp"
```
若需 Linux SQLite 存储合同测试，使用单独的纯 Rust Cargo harness 直接引用当前工作树的 storage.rs，并锁定同版本的 rusqlite/serde/sha2 等依赖；测试只能访问合成临时 SQLite（不读取真实任务数据库）。这只是业务数据层验证，不等价于原生 Tauri IPC 或桌面程序。
它不能替代真实 Mac/Windows Tauri 原生编译、安装包、菜单栏/托盘、全局按键、窗口聚焦、系统材质与真机升级验证。正式公证/签名/发布继续受独立保护流程约束。
