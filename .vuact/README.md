# @vuact 发布流水线

把 [vuejs/core](https://github.com/vuejs/core) 的上游版本自动搬进本 fork，打上我们的补丁，
重新发布成 `@vuact/runtime-dom`。

入口：`.github/workflows/upstream-sync.yml`，逻辑在 `.vuact/lib/`。

## 设计

两条轨道，互不影响：

| 轨道 | 分支 | 跟随的上游 | npm dist-tag |
| --- | --- | --- | --- |
| stable | `dev` | 最新的稳定 tag（`v3.5.46`） | `latest` |
| prerelease | `next` | 最新的预发布 tag（`v3.6.0-rc.17`） | `next`（同时镜像 `beta`） |

每次运行：

1. `git fetch upstream --tags`，解析目标 tag；
2. 把分支 **rebase** 到该 tag（`git rebase --onto v<new> v<old> <branch>`），force-push；
3. 计算版本号 `<upstream>-vuact.<n>`（`n` 从 registry 已发布的版本里推出来，不需要在仓库里存状态）；
4. `pnpm install` → `pnpm run build runtime-dom` → `pnpm run build-dts`；
5. 在 release 分支上盖章 manifest（改包名 / 版本号 / 依赖），提交；
6. 校验产物；
7. 用 npm trusted publishing（OIDC）发布；
8. 给**被发布的那个提交**打 tag `pkg/vuact-runtime-dom/<version>`。

### 为什么版本号不在补丁里

旧分支把 `"version": "3.5.28-vuact.1"` 和包名改名一起放在了补丁提交里。上游每次发版都会改
`package.json` 的 version 行，而改名和版本号是相邻两行 —— 三方合并必然冲突。实测 rebase
到 `v3.5.46` 当场冲突。

所以现在的划分是：

- **补丁只改结构**：目前只有一个提交 `feat: export rendererOptions`（把
  `packages/runtime-dom/src/index.ts` 里的 `rendererOptions` 导出，供 vuact 自建 renderer 复用）；
- **版本号、包名、依赖全部在发布时盖章**（`.vuact/lib/stamp.mjs`），只存在于 `release/v*`
  分支和 tag 上，`dev` / `next` 永远保持"上游 + 补丁"的干净状态。

代价是 `dev` 上的 `package.json` 里包名仍是 `@vue/runtime-dom`。这没关系：分支只是构建源，
对外身份由发布产物决定。

### 为什么用 `-vuact.N`

- 同一上游版本需要重发（补丁修错、构建问题）时，`N` 自增，不会和已发布版本撞车；
- 稳定版进 `latest`，RC 只进 `next`，`latest` 不会被预发布污染；
- 消费者请装精确版本或依赖 dist-tag，不要指望 `^3.5.46` 命中 `3.5.46-vuact.0`
  （semver 里预发布版本不满足普通 range）。

## 一次性准备

### 1. npm Trusted Publisher

npmjs.com → `@vuact/runtime-dom` → Settings → Trusted Publisher → GitHub Actions：

| 字段 | 值 |
| --- | --- |
| Organization or user | `yinhangfeng` |
| Repository | `vue-core` |
| Workflow filename | `upstream-sync.yml` |
| Environment | 留空 |

不需要配 `NPM_TOKEN`。工作流带 `id-token: write`，npm ≥ 11.5.1 会自动换取短期凭证并附加
provenance 签名；工作流里那一步 `Ensure npm supports trusted publishing` 就是在兜这个版本要求。

### 2. `SYNC_TOKEN` secret（必需）

上游每次发版都会改 `.github/workflows/*`，而 **`GITHUB_TOKEN` 永远拿不到 `workflows` 权限**
（GitHub 不提供这个权限位）。没有 PAT 时，rebase 完成后推送会直接被拒：

```
! [remote rejected] HEAD -> dev
(refusing to allow a GitHub App to create or update workflow ... without `workflows` permission)
```

在仓库 Settings → Secrets and variables → Actions 里加 `SYNC_TOKEN`，建议用**只授权本仓库**的
fine-grained PAT（Contents: Read and write，Workflows: Read and write，其它全不给）。

> 注意：仓库 secrets 对仓库内所有 workflow 可见，而本仓库还带着从上游继承来的 `ci.yml` /
> `test.yml`。所以这个 PAT 必须最小权限、只限本仓库，不要用全仓库通配的个人 token。

工作流里 `secrets: inherit` 会把 `SYNC_TOKEN` 传给 `_release.yml`，checkout 用它作为
持久化凭据；没配时会打一条 warning 并在 push 那步失败。

### 3. 允许 force-push `dev`

工作流会 `git push --force-with-lease` 覆盖 `dev`。如果 `dev` 开了分支保护：

- 要么允许 force push；
- 要么把 `github-actions[bot]` 加进 bypass 名单。

否则第 2 步就会失败（且不会有任何发布动作，这是安全的失败方向）。

### 4. 首次归一化 `dev`

当前 `dev` 的两个补丁提交里含版本号，**必须先归一化一次**，否则第一次运行必定冲突：

```bash
git fetch origin
git checkout -B dev origin/ci/auto-sync   # 本分支：干净补丁 + 流水线文件
git push --force-with-lease origin dev
```

归一化后 `dev` 的上游基座是 `v3.5.28`，第一次运行会由流水线自动搬到最新的 `v3.5.46`。

## 日常操作

- **自动**：每 6 小时（cron `23 1,7,13,19 * * *`）跑一次；没有新上游版本时直接跳过。
- **手动**：Actions → `upstream-sync` → Run workflow。
  - `track`：`both` / `stable` / `prerelease`；
  - `target`：强制指定上游版本，例如 `3.5.46`、`3.6.0-rc.17`；
  - `force`：分支已经基于目标版本时也发一版（`n` 自增）；
  - `publish=false`：只 rebase、构建、校验，不发布也不打 tag（试跑用）。
- **补发**：上游版本没变但想重发，用 `force=true`。

## 失败处理

**rebase 冲突**（最可能的失败）：流水线会列出冲突文件、`git rebase --abort` 保持干净，然后失败，
不会构建也不会发布。本地修复：

```bash
git fetch upstream --tags
git checkout dev
git rebase --onto v3.5.46 v3.5.28
# 解决冲突，说明补丁语义是否仍然成立
git rebase --continue
git push --force-with-lease origin dev
```

修完再手动跑一次工作流即可。如果上游把 `rendererOptions` 相关代码重构了，这里正是需要人判断的地方 ——
自动"取某一侧"是错的，宁可红。

**构建/校验失败**：`.vuact/lib/verify.mjs` 会在发布前拦住这些问题（历史上真发生过前两个）：

- 依赖里出现 `workspace:*`（`3.5.13-vuact.0`、`3.5.28-vuact.1` 就是这么坏掉的，装不上）；
- 包名/版本号不是预期的盖章值；
- `@vue/*` 依赖没有精确钉在目标上游版本；
- `exports` 声明的入口文件缺失或为空；
- 构建产物里 `rendererOptions` 导出消失（补丁被吞）；
- `npm pack` 出来的 tarball 缺文件或体积异常。

**发布成功但后面的步骤失败**：`dev` 已经推进、npm 版本已发出但 tag 没打。重跑会因为"已发布"而跳过，
需要 `force=true` 补一版，或手工 `git tag` + push。

## 本地调试

脚本都是零依赖的 `node`，可以在本地直接跑（需要先 fetch，脚本本身不联网取 git ref）：

```bash
git remote add upstream https://github.com/vuejs/core.git
git fetch upstream --tags
git fetch origin --prune '+refs/heads/*:refs/remotes/origin/*'

node .vuact/lib/sync.mjs --track stable --branch dev --force   # rebase + 判定是否要发
node .vuact/lib/version.mjs --upstream 3.5.46                  # -> 3.5.46-vuact.0
node .vuact/lib/stamp.mjs   --upstream 3.5.46 --version 3.5.46-vuact.0
node .vuact/lib/verify.mjs  --upstream 3.5.46 --version 3.5.46-vuact.0
```

`sync.mjs` 退出码：`0` 正常（可能跳过）、`2` rebase 冲突、`1` 致命错误。

> 本机用内网 bnpm 镜像时，pnpm 12 的供应链策略会因为镜像缺 `time` 元数据而误报
> `ERR_PNPM_TRUST_DOWNGRADE`。CI 走公共 npm，不受影响；本机验证加
> `--registry=https://registry.npmjs.org` 即可。

## 约束与已知限制

- **`dev` / `next` 由流水线独占**。不要往 `dev` 合并 PR —— merge commit 会在下次 rebase 时被
  展平重放，容易产生意外。要改补丁就在 `dev` 上追加普通 commit（保持线性）。
- 新增补丁 = 在 `dev` 上多一个 commit。它必须能应用到后续上游版本上；应用不上就按上面的冲突流程处理。
- 3.5 线与 3.6 线工具链不同（3.6 用 pnpm 12 + Rolldown + `vp`）。构建统一走
  `pnpm run build` / `pnpm run build-dts`，由各分支自己的 `package.json` 决定实现，所以不用在这里分支判断。
- 流水线不做"代码是否等于上游"的比对，它信任 `git rebase` 的结果；真正的一致性靠
  `verify.mjs` 的产物校验和 tag 指向被发布的那个提交来保证。
- 回滚：`npm dist-tag add @vuact/runtime-dom@<旧版本> latest` 只改 tag 不动产物；
  `npm unpublish` 有 72 小时窗口限制，慎用。
- tag 故意命名成 `pkg/vuact-runtime-dom/<version>`：上游 `release.yml` 监听 `v*` 标签，
  任何以 `v` 开头的新 tag 都会去跑一遍上游那套 Release 流程（它带
  `if: github.repository == 'vuejs/core'`，不会真的发布 `@vue/*`，但会白跑全量测试）。
- 每次 force-push `dev` / `next` 都会触发上游继承来的 `ci.yml`（push 到任意分支）。这算免费的
  回归验证，但如果它红了，先确认是不是 fork 环境本身的问题，别当成我们补丁坏了。

## 补发历史版本（backfill）

`upstream-sync` 平时只发"最新"那个上游版本。如果 fork 停了一段时间，中间的正式版不会自动补，
这时用同一个 workflow 的补发模式（只能手动触发），把版本号填进 `backfill` 输入：

```
backfill = 3.5.29,3.5.30,...,3.5.45     # 逗号分隔
publish  = true                          # false = 只构建校验
```

**为什么不是独立的 workflow 文件**：npm 的 Trusted Publisher 绑定的是 **workflow 文件名**。
另建一个 `backfill.yml` 会让 `npm publish` 拿不到 OIDC 凭据，直接 `ENEEDAUTH`（踩过一次）。
所以补发必须是 `upstream-sync.yml` 里的一个 job。

行为要点：

- 每个版本按各自 tag 的 `packageManager` 选 pnpm（3.5.29 是 10.30，3.5.46 是 12.21），
  所以不能预先统一装一个 pnpm；构建统一走 `pnpm run build` / `pnpm run build-dts`；
- 每个版本跑在**独立子进程**（`.vuact/lib/backfill-one.sh`）里。bash 在 `if ! fn` 这种条件上下文里
  会忽略 `set -e`，早期版本因此给发布失败的版本也打了 tag —— 子进程能保证发布失败就绝不走到打 tag；
- 单个版本失败不会中断整批，最后汇总报红；已发布的版本会被跳过，重跑即可续上；
- 只有**最新的稳定版**有资格拿 `latest`，其余落辅助 tag `backfill`，
  避免补旧版本把 `latest` 往回拖。补完后可以清掉辅助 tag（需要带 token 的 npm 登录，OIDC 只覆盖 publish）：

```bash
npm dist-tag rm @vuact/runtime-dom backfill
```

- 每个版本都会打 `pkg/vuact-runtime-dom/<version>` tag，指向带盖章 manifest 的那次提交。

注意：自动模式（`backfill` 留空）只补"比已发布的最高版本更新的"版本。要填中间的洞（比如已发 3.5.46、
缺 3.5.29–3.5.45），必须显式列出来。
