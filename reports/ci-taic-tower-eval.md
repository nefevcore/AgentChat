# CI 流程评估 + 家庭主机 spire-tower（塔机）发挥空间调研与落地记录

> 性质：调研 + 试点落地记录（只读评估 + 用户拍板后的两项实施）
> 状态：现行 · 2026-12-30（12-31 补写完稿）· 关联 cr-2210 / cr-2211
> 读者：发版流程维护者、考虑用塔机做 CI/预检的人

## 结论速览

- **一行推荐**：塔机不接 GitHub Actions runner、也不给 git 做中转；当「局域网 Linux 预检机」（已落地：node 24 + pnpm 12.4.1 + `scripts/remote-preflight.ps1`，CR cr-2210 / 提交 `8fe4c829`）。git 不稳的根因是 HTTPS 被 TLS 指纹定向拦截，治本是给 GitHub 账号加 SSH 公钥走 `ssh.github.com:443`（或沿用 `scripts/git-github-relay.cjs`）。
- **首跑即抓到两个 Linux 专属发版阻断**（Windows 本机全绿）：`ac-envelope-core` 不建 `<dataRoot>/ipc` 目录导致 POSIX unix socket `listen EACCES`（56 个测试文件失败 + e2e-bundle 超时，cr-2211 待修）；`dist-tarballs/` 未入库导致 GitHub checkout 的 `pnpm install --frozen-lockfile` 必失败。**v0.9.0 打 tag 前两者必须解决。**

## 一、当前 CI / 验证全流程

### 1.1 触发面

`.github/workflows/` 三个工作流**只在 tag 与手动 dispatch 触发**，日常 push / PR 无 CI：

| workflow | 触发 | 运行器 | 主要步骤 |
|---|---|---|---|
| `publish.yml` | tag `v*` / dispatch | ubuntu-latest | checkout → pnpm → node 24 → `pnpm install --frozen-lockfile` → `check:deps` → `build:frontend` → `pnpm test`（全量）→ `build:bundle` → 升 npm≥11.5 → OIDC `npm publish` |
| `desktop.yml` | tag `v*` / dispatch | win/ubuntu/macos-latest 三腿 matrix | install → check:deps → build:frontend → build:bundle → electron-builder 打包 → sha256 基准 → scp 到 47.110.63.135 staging；收尾 manifest job 换入 + 读回比对 + gen-manifest + 上传 GitHub Release 信任锚 |
| `mobile.yml` | tag `m*` / dispatch | ubuntu-latest + Java 17 + Android SDK | install → build:frontend → mobile `pnpm install` + sync-webui + `cap sync` → `gradlew assembleDebug` → 上传 APK |

### 1.2 脚本链与耗时 / 资源（本地实测 + 档案）

| 步 | 命令 | 本机实测 / 估计 | 资源 | 失败面 |
|---|---|---|---|---|
| 安装 | `pnpm install --frozen-lockfile` | 冷装约 1–3 分钟（本地残留时数秒；`--clean` 档多 2–4 分钟） | 网络 npm 源 / pnpm store；node_modules 约 1.35GB、磁盘 ~3GB；内存 1–2GB | 本地残留掩盖干净安装问题；`dist-tarballs` 缺失（见 §4） |
| 依赖卫生 | `pnpm check:deps` | 4s（塔机）/ 秒级 | CPU 低 | 声明/深路径/循环/跨域/相位规则（历史 R4 反复翻车） |
| 前端构建 | `pnpm build:frontend` | 8s（塔机）/ 10–30s | CPU 中；内存 ~1–2GB | Linux 大小写敏感（uplot `uPlot.min.css` 历史翻车）；跨包 bare import 解析链 |
| 全量测试 | `pnpm test`（vitest 单次全量） | 本机 14 线程 117s（743 文件/6692 用例）；塔机 6 核 332s（769 文件） | CPU 满载（worker 数≈核数）；内存峰值 2–4GB | 慢机超时假红（历史放宽 60s）；平台差异（Linux 路径/大小写/node:net unix socket） |
| 发布 bundle | `pnpm build:bundle` | 6s（塔机） | CPU 中；磁盘数百 MB | 与发布形态差异相关（dev 能跑 ≠ bundle 能跑） |
| bundle e2e | `node scripts/e2e-bundle.mjs` | 本机数十秒（塔机 60s 超时失败，见 §4） | 起 dist 宿主+壳子进程；内存 ~1–2GB | bundle 形态 / 平台差异；数据根 ipc 目录 |
| 桌面打包 | `electron-builder` ×3 腿 | 分钟级（含下载 Electron 二进制 ~100MB/腿） | 磁盘 GB 级、内存 2–3GB；需 win/mac 真平台 | electron-builder 怪癖、签名/Gatekeeper、scp 抖动 |
| 移动 APK | Gradle `assembleDebug` | 分钟级（首次下载依赖更久） | 需 Java 17 + Android SDK（GB 级）；内存 4GB+ | SDK/JDK 版本、cap sync |
| 本地预检 | `pnpm release:preflight` | 同序六步（+ `--clean` / `--wsl` 两档）；`--clean` 多 2–4 分钟 | 同 CI install+test 面 | 历史首发「没有一次直接全绿」，主因=平台/形态/环境三类边界 |

### 1.3 塔机首跑补充实测（12-30，空闲态）

同步（rclone，增量 6.1s / 首次 89.3s）；install 73s（冷 store）→ check:deps 4s → build:frontend 8s → test 332s（56 failed / 707 passed / 6 skipped）→ build:bundle 6s → e2e-bundle 60s 超时。（详见 §4）

## 二、「git 不稳定又慢」到底卡在哪

- **不是仓库大**：单分支 2487 commit，`.git` 约 162MB，仅 2 个 >1MB 跟踪文件（vendor 前端库）；本地领先 origin/main 167 commit（5723 objects / 2158 文件，松散对象约 6MB）；main 停在 12-26。
- **卡在推送通道**：HTTPS git 反复 `Connection was reset` —— 复盘（release-ci-postmortem §2.6）已定性为 **TLS 指纹定向拦截**（Node TLS / curl 通、git 的 ClientHello 被 reset；SSH 443 协议通）。目前 `git ls-remote` 1.1s、`push --dry-run` 3.3s 可通，属间歇。
- **SSH 备选未授权**：`~/.ssh/config` 已配 `Host github.com → ssh.github.com:443`，但 `ssh -T git@github.com` 报 `Permission denied (publickey)`（公钥未加进 GitHub 账号）；本机凭据是 OAuth token（scope 仅 gist/read:org/repo/workflow，无 `admin:public_key` 无法代加公钥；浏览器也无登录态）。
- **塔机帮不了 git**：塔机到 github.com 0.62s、codeload 2.2MB/s ≈ 本机 2.4MB/s；经 ECS 隧道只有 0.2MB/s，走塔机中转只会更慢。

## 三、塔机家底与可达性（实测）

| 项 | 实测值 |
|---|---|
| 机型 | spire-tower，Ubuntu 24.04，i5-8400 6C/6T |
| 内存 | 7.7GB + 4GB swap（训练时段 ~80% CPU / 22% MEM；12-30 早空闲 load 0.00、avail ~7.1GB） |
| 磁盘 | 1.8T，已用 23G |
| GPU | GTX 1060 6GB |
| 工具链（装机前） | git 2.43 / curl / python3.12；无 node/npm/pnpm/java/docker/rg |
| 工具链（装机后） | sf 用户目录：node v24.24.0、npm 11.21.3、pnpm 12.4.1（`~/.local/opt/node`，`~/.local/bin` 软链；不改系统服务） |
| 网络 | 2.4GHz WiFi（51Mbit/s，-59dBm），局域网 ssh 实测 1.6MB/s；隧道入口 47.110.63.135:6022（ECS 反向 SSH，只转 22）外网侧约 0.2MB/s |
| 公网暴露 | 无公网 IPv4（有 IPv6 地址，不可假定可入站）；唯一入站口=ECS 隧道 |
| 安全现状 | sf 在 sudoers、ufw inactive、sshd 禁密码 |

## 四、塔机首跑结果与两个 Linux 专属阻断

### 4.1 实施与脚本

- `scripts/remote-preflight.ps1`（cr-2210，提交 `8fe4c829`）：rclone sync（Windows 无 rsync，走 `tower-lan`/`tower` sftp remote，排除 `.git/node_modules/workspace/sandbox/.dsh/dist/.pnpm-store/mobile/bin/AgentChat.exe`，**保留 dist-tarballs**）→ ssh 塔上跑六步 → 日志落 `sandbox/remote-preflight-<stamp>.log`；支持 `-HostAlias tower`（隧道）、`-SkipSync`。
- **跳过判据**（`-SkipIfBusy` 缺省开，先于任何步骤，命中任一 exit 3）：① 进程匹配 `zero_train.py` / `SpireHost`；② tmux 有 `train` 会话；③ GPU 利用率 >30% 或显存 >500MiB；④ 1 分钟负载 ≥2.0；⑤ MemAvailable <1536MB。
- 装机后首次同步：89.3s（~35MB/2567 文件）；增量复跑 6.1s。

### 4.2 阻断 1：POSIX unix socket 父目录缺失（cr-2211）

`ac-envelope-core` 的 `listenIpcConns` / `socketPathFor` 直接 `server.listen(<dataRoot>/ipc/<id>.sock)`，不 `mkdir <dataRoot>/ipc`；Linux 上父目录缺失报 `listen EACCES`（Windows named pipe 无此需求，本机恒绿）。首跑 EACCES 232 处，波及 **56 个测试文件**（ac-face / ac-post-office / host / shell 启动类），`e2e-bundle` 因 `/tmp/ac-bundle-e2e-*/ipc/post-office.sock` 同样 boot 超时。另有 `ac-host-rows/tests/workspaces.test.ts`、`ac-webui-core/tests/manifest.test.ts` 等 Windows 路径假设。修法：listen 侧创建目录（根因修复）+ 修测试平台假设。

### 4.3 阻断 2：`dist-tarballs` 未入库

`pnpm-lock.yaml` overrides 指向 `file:dist-tarballs/*.tgz`（3 个包，约 563KB，`.gitignore` 拦、未入库；GitHub API 查 `contents/dist-tarballs` = 404）。GitHub checkout 无此目录 → publish/desktop 的 `pnpm install --frozen-lockfile` 会 `ERR_PNPM_TARBALL_READ_LOCAL_TARBALL`；且上述 56 个 Linux 测试失败在 ubuntu runner 同样会红。**v0.9.0 打 tag 前必须处理**（三选一：改走 npm 包 / 3 个 tgz 随仓库入库 / workflow 加一步从源仓 pack 出 tarball）。

## 五、方案取舍

| 方案 | 适配 | 不适配 / 风险 | 成本 |
|---|---|---|---|
| A. self-hosted Actions runner | 仅 publish.yml 的 Linux 测试/构建段（tag 触发时） | 仓库公开 + 家庭局域网 + sf 有 sudo：任何改 main 的 workflow 或 fork PR 可在家里跑代码；8GB 与夜间训练抢资源重演慢机超时；win/mac/Android 腿跑不了；无 docker 隔离；收益低（事件仅 tag） | 中高，不推荐 |
| B. 局域网 Linux 预检机（已落地） | 干净安装 + Linux 大小写/平台真环境验证（历史两大翻车面）；日常发布前跑一遍 | 不覆盖桌面三腿/APK/联网发布动作；不能替代 GitHub runner；塔机 WiFi 慢（增量秒级/全量分钟级） | 低（已落地） |
| C. git 侧 | 塔机只作只读灾备（已有每日 rclone 备份，可做 bare mirror） | 塔机做 git 代理/中转（隧道 0.2MB/s 更慢；同受 TLS 指纹问题）；治本=SSH 443 公钥授权 + 本地 relay 兜底 | 极低 |

## 六、推荐方案与工作量

1. **先修 cr-2211（预估 1–2 小时，含塔机复验）**：`listenIpcConns` 建 `<dataRoot>/ipc`；修两处 Windows 路径假设测试；`pwsh scripts/remote-preflight.ps1` 跑到六步全绿（塔机空闲窗口约 8 分钟）。
2. **拍板 dist-tarballs 供给（决策 10 分钟，实施 0.5–1 小时）**：推荐「workflow 加一步从源仓 pack tarball」或「随仓库入库 3 个 tgz（563KB）」——需风栗定。
3. **git 走 SSH443（需要风栗登录/2FA，10 分钟）**：公钥 `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAILgLLoF3bGdmbD5xuZ1VcVAxjQBFkAaouKtMy2IImX9V agentchat-dev-push` 加进 GitHub 账号 → `ssh -T git@github.com` → `git remote set-url origin git@github.com:nefevcore/AgentChat.git` → 连测 ls-remote/fetch → push 167 commit + tag v0.9.0（需授权）。
4. 可选：给 GitHub-hosted 加 PR/push 预演 workflow（不碰塔机）；本地 `git gc` 合包 + 塔机 bare mirror。

## 附：产物坐标

- 脚本：`scripts/remote-preflight.ps1`（cr-2210，提交 `8fe4c829`）
- CR 详情：`cr/logs/cr-2210.md`；后续计划 CR：cr-2211
- 首跑日志：`sandbox/remote-preflight-20261230-072907.log`
