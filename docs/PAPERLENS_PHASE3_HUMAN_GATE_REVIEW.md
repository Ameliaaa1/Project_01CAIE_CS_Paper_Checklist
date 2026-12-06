# PaperLens Phase 3 · Human Gate #3 审核清单

Status: `APPROVED`

Owner: Repository maintainers

Created at: `2026-12-04T01:05:33Z`

Authoritative scope: Phase 3 验证、Human Gate #3 签署和生产发布记录。

Related documents:

- [主实施计划](STREAMLINED_EXECUTION_PLAN.md)
- [Phase 2 签批和输入范围](PAPERLENS_PHASE2_IMPLEMENTATION_PLAN.md)
- [R6 冻结基线](../data/phase2-v1-r6-golden-baseline.json)
- [R6 人工复查结果](../data/human-gate2-r6-review-results.json)

## 实施结果

Phase 2 已在 `codex/paperlens-phase1` 以 `7ab4a7c3` 独立提交。Phase 3 的生产版本来自同一分支的批准提交 `1abfccef`，Human Gate #3 已签署，线上验收已通过。覆盖范围是 0478 和 9618。

- [生产 RAG 生成命令](../scripts/build-production-rag-index.js) 核对 R5、R6、人工签批和两份旧索引的 SHA-256。当前产物位于 `generated/production-rag-index/`，含 1,690 道题、5,180 个评估范围和 262 幅原卷图。1 道撤题作为保留记录，可按题号查看官方说明。
- 本地产物使用 BM25 与持久化稀疏向量。外部嵌入用可选的可信模块接入，已用替身检验落盘和本地回退。复跑命中相同产物。历史评估以相同撤题搜索策略回放时，60 条查询在三种算法的 180 组排名和 1,785 个分数完全一致。
- [后端](../server.js) 按 R6 的官方小问、分值、评分条目和来源页码约束 AI 生成。图形评分需要回看原评分表，撤题直接返回官方声明。已存的试用记录可使用旧版题号打开同一规范题目。相似题和默认练习排除撤题。
- [前端](../public/index.html) 支持 9618 A2 Paper 3 理论和 Paper 4 程序设计、按卷筛选、题干结构、原卷图、评分表及出处。评分表中的原图提供精确 PDF 页码和原图链接。
- [PostgreSQL 端到端测试](../tests/phase3-postgres-runtime.test.js) 在脱敏的临时回环实例上验证既有两份迁移。首次部署成功，第二次执行无待应用迁移，`prisma migrate status` 确认已同步。并发测试验证 6 次登录最终仅有 3 个活跃会话，4 次并发试用搜索中仅 2 次消耗额度，另验证已授权访问、登出和软删除行为。

生产派生索引清单 SHA-256

```text
e8a401e9b9f2b15cb2a9584a34abd842c32b6a7a093fbdd8cc8b524a0b059002
```

Phase 1 R5、Phase 2 R6、两份旧生产索引及人工记录均通过字节级复核。

在 5,180 个范围中，4,967 个有足够的纯文本评分证据，212 个需回看评分原图，1 个已撤题，`INSUFFICIENT_QUESTION_SOURCE` 为 0。原有两项空小问题干通过通用渲染流规则恢复来源绑定。两题均使用试卷第 8 页的共用题干，分别保留 `Sequential files` 和 `Random files` 的小问标签。评分表分别位于第 8 页和第 9 页，各 2 分。冻结题干和索引文件字节未变。

## 实测命令

| 命令 | 实测结果 |
| --- | --- |
| `npm test` | 退出码 0，30 组 npm 测试任务通过，Phase 3 组为 36/36，新增环境预检、联调编排和 Staging HTTP 的 16 项离线断言通过。 |
| `npm run validate:docs` | 退出码 0，0 项阻断。 |
| `npm run validate:docs:changed -- --base HEAD` | 退出码 0，0 项阻断。 |
| `npm run test:database-rehearsal` | 退出码 0，3 个套件通过。实际 PostgreSQL HTTP 并发测试为 1/1，本轮已在临时回环 PostgreSQL 复跑。 |
| `npm run build:production-rag-index` | 退出码 0，保留 266 个文件的 SHA-256，144 个目录为 `0755`，266 个文件为 `0644`。 |
| `npm run verify:deploy-bundle` | 退出码 0，46,576,113 字节核心资产校验通过。 |
| `npm run build` | 退出码 0，部署预检、Prisma 生成和旧索引只读校验通过。 |
| `npm run verify:live-openai` | 无密钥时按预期退出 1。隔离的离线替身和正式 PDF 引用核验通过，真实联网尚待执行。 |

## Vercel 预构建检查

`npm run verify:deploy-bundle` 只读验证生产派生索引和运行文件。当前索引根目录及裁图目录权限为 `0755`，常规文件可读取。预检记录 RAG 索引 **37,850,269** 字节及核心文件合计 **46,576,113** 字节，以 250 MB 常规函数预算核对这些资产的体量。最终函数封装还须计入依赖和运行时。 [Vercel Functions 限制](https://vercel.com/docs/functions/limitations)

`npm run build` 先校验部署资产。Vercel 仍通过 `npm run build` 构建，缺少索引会在 Prisma 生成前失败。由于派生索引未纳入 Git，应在挂载了 `generated/production-rag-index/` 的构建环境执行 `npm run verify:deploy-bundle` 和 `vercel build`。审批后可从已检查的输出执行 `vercel deploy --prebuilt`。下文另记 Preview 完整函数包实测。 [Vercel 预构建部署说明](https://vercel.com/docs/cli/deploy#prebuilt)

## 手动抽测真实 OpenAI

在已构建生产索引的隔离环境中，以进程环境注入 `OPENAI_API_KEY`，再执行 `npm run verify:live-openai`。命令覆盖普通文字、原生表格和伪代码三类真题，各走一次讲解和批改 API，并校验官方条目、原文和物理页码。撤题与图文拒答在真实模型调用前验证。需要核验可选的向量供应商时，再设置 `RAG_EMBEDDING_PROVIDER_MODULE`。缺少 API Key 时命令退出非 0。本轮离线替身完成 6 次已核验的模型调用，3 条拒答路径均为 0 次模型调用。引文只允许从与引用 ID 对应的 `citations[].text` 连续复制，保留空格和换行。缺密钥路径已实测，联网仍待有授权密钥时执行。

## PostgreSQL 演练前提

本轮使用本机临时 PostgreSQL 实例演练。复跑时在随机回环端口启动 PostgreSQL，为 `paperlens_rehearsal` 准备一次性数据库，并设置 `NODE_ENV=test`、`BILLING_PROVIDER_ENABLED=false`、`PAPERLENS_DATABASE_REHEARSAL_SCOPE=LOCAL_EPHEMERAL_ONLY`、24 位十六进制的 `PAPERLENS_DATABASE_REHEARSAL_RUN_ID` 和 `PAPERLENS_DATABASE_REHEARSAL_PORT`。仅将 `DATABASE_URL` 指向经 [临时目标校验器](../tests/helpers/ephemeral-database-target.js) 检查的回环地址，确认测试迁移就绪后执行 `npm run test:database-rehearsal`。

无本地 PostgreSQL 时，可使用已迁移的隔离 Neon Staging 或 CI 分支。从测试密钥存储注入 `DATABASE_URL` 及 `DB_B0_R1_EPHEMERAL_PROJECT_ID`、`DB_B0_R1_EPHEMERAL_BRANCH_ID`、`DB_B0_R1_EPHEMERAL_BRANCH_NAME`、`DB_B0_R1_EPHEMERAL_ENDPOINT_ID`、`DB_B0_R1_PARENT_BRANCH_ID`，运行下列命令。

```sh
(
  unset PAPERLENS_DATABASE_REHEARSAL_SCOPE PUBLIC_BASE_URL VERCEL_ENV VERCEL_TARGET_ENV
  unset OPENAI_API_KEY RAG_EMBEDDING_PROVIDER_MODULE KV_REST_API_URL KV_REST_API_TOKEN
  unset UPSTASH_REDIS_REST_URL UPSTASH_REDIS_REST_TOKEN
  export NODE_ENV=test BILLING_PROVIDER_ENABLED=false DB_B0_R1_DATABASE_SCOPE=EPHEMERAL_ONLY
  node -e 'require("./tests/helpers/ephemeral-database-target").requireEphemeralDatabaseTarget()' &&
    npm run test:database-rehearsal
)
```

## Staging 配置自检和联调

[Staging 环境模板](../.env.staging.example) 分别列出 Neon 隔离分支与实际运行所需的变量。将模板复制到仓库外的私有文件，再通过隔离子进程注入真实测试值。下面的命令只在配置预检通过后才会执行联调。以可信的 shell 赋值格式维护该文件，并对含特殊字符的值加引号。

```sh
env -i PATH="$PATH" /bin/sh -c '
  set -a
  . "$1"
  set +a
  npm run verify:env -- --mode staging-rehearsal &&
    npm run verify:staging
' sh /private/path/paperlens-staging.env
```

`verify:env` 只读检查当前进程配置和部署资产。`--mode staging-rehearsal` 验证隔离 Neon 或临时回环数据库。Neon 迁移使用同一隔离分支的直接连接端点。生产 endpoint 和生产分支无法通过 Staging 核验。`npm run verify:env -- --mode production-preflight` 可单独核验即将用于生产的进程配置，数据库检查仅解析目标与格式，不连接数据库。

`verify:staging` 先执行同一 Staging 配置检查，再依序应用隔离库迁移并检查迁移状态和 schema、执行数据库演练和实际 OpenAI 抽测，最后用临时用户跑通本机 HTTP 流程并清理测试记录。

本次只读盘点发现本机 `.env.local`、当前进程均缺少 `DATABASE_URL`、`SESSION_SECRET`、`OPENAI_API_KEY`、`PUBLIC_BASE_URL`、支付禁用标志和 Neon 隔离分支参数。`.vercel/` 已有项目链接文件，待注入 Staging 配置并核验完整函数封装。现有环境文件不用于本次联调。真实远程 Staging 和 OpenAI 联网验证待取得隔离配置。

| 检查 | Staging 准备轮实测 |
| --- | --- |
| `npm run verify:env -- --mode staging-rehearsal` | 按预期退出 1。部署资产通过，12 项必需项缺失，涵盖数据库 URL、Neon 分支参数、`NODE_ENV`、会话密钥、OpenAI 密钥和两项支付禁用设置。`PUBLIC_BASE_URL` 在回环演练中可留空。 |
| `npm run verify:env -- --mode production-preflight` | 按预期退出 1。生产部署配置缺少数据库 URL、会话密钥、OpenAI 密钥、HTTPS origin 和两项支付禁用设置。检查未连接任何数据库。 |
| `npm run verify:staging` | 预检按预期退出 1，后续步骤为空。远程隔离库和真实 OpenAI 待实际配置。 |
| 本机 Prisma 一致性 | 两份迁移应用、迁移状态和只读 schema 对比均通过。覆盖临时回环数据库。 |
| 本机 Staging HTTP 冒烟 | 8/8 项通过。覆盖匿名访问边界、真实 PostgreSQL 注册与登录、试用搜索、题目查看、相似题排除撤题、官方撤题标签及评分 PDF，临时用户记录已清理。 |

## 2026-12-04 初次上线前复核

Phase 3 本地实现提交为 `f9d185784c957581eae4e1661e36bfd3d25c7ac9`，父提交为 `7ab4a7c3`。提交范围为 34 个文件。凭据文件、派生索引、验证输出、历史 Gate #1 审核文件、R 历史和 Python 缓存均排除在提交之外。

| 检查 | 当前结果 |
| --- | --- |
| `npm run verify:env -- --mode staging-rehearsal` | 退出 1。部署包通过。缺少 `DATABASE_URL`、`NODE_ENV`、`SESSION_SECRET`、`OPENAI_API_KEY`、`BILLING_PROVIDER_ENABLED`、`BILLING_ENVIRONMENT`、`DB_B0_R1_DATABASE_SCOPE`、`DB_B0_R1_EPHEMERAL_PROJECT_ID`、`DB_B0_R1_PARENT_BRANCH_ID`、`DB_B0_R1_EPHEMERAL_BRANCH_ID`、`DB_B0_R1_EPHEMERAL_BRANCH_NAME` 和 `DB_B0_R1_EPHEMERAL_ENDPOINT_ID`。 |
| `npm run verify:staging` 和 `npm run verify:live-openai` | 在只读前置检查处停步。未启动真实 Staging 迁移、数据库调用或 OpenAI 请求。前述本机 PostgreSQL 和替身验证作为独立历史证据保留。 |
| Preview `vercel build` | npm 本地缓存已有 CLI。当前工作区缺少可核验的 Preview 项目设置与环境，且没有 `.vercel/output/functions/api/index.func`。完整函数大小和包内路径待实测。 |

本地部署预检的核心资产字节数与实际 Vercel 函数包分开记录。取得已确认的 Preview 配置后执行本地 `vercel build`，再核验 `api/index.func` 的完整体积须严格低于 250 MB，计入依赖和 Prisma 引擎。逐项确认包内存在 `generated/production-rag-index/`、`data/phase2-v1-r6-golden-baseline.json`、`data/human-gate2-withdrawal-review.json` 与 `public/assets/paperlens-data.js`。 [Vercel build](https://vercel.com/docs/cli/build) · [函数包限制](https://vercel.com/docs/functions/limitations)

## 2026-12-04 隔离 Staging 实测

初次真实联调出现 30 秒上游请求超时，另有长引文包含控制字符。将超时延长到 40 秒并收紧提示后，定向诊断在 6,113 ms 收到 HTTP 200，但模型仍把带控制字符的六行引文返回给应用，严格校验将其判为 `UNVERIFIED_CITATION`。

最终修复将每条引文的候选短片段绑定到它自己的来源 ID。模型优先选取可逐字匹配的 ASCII 片段。只有 ASCII 标题时，含 Unicode 的评分正文仍可供选择。完整评分规则继续参与解释和判分，返回的引用仍须通过对应来源的精确子串校验。每个请求最多发起一次 OpenAI 调用。离线审计覆盖 6,518 个可绑定范围，所有候选片段均通过对应来源的精确匹配。

| 检查 | 本轮实测 |
| --- | --- |
| `npm run verify:env -- --mode staging-rehearsal` | 退出 0，15/15 项通过，隔离 Neon 直连身份核验通过。 |
| `npm run verify:staging` | `PASS`，6/6 步通过。迁移应用、迁移状态、schema 一致性及数据库演练均在隔离分支通过。 |
| 真实 OpenAI | `gpt-4.1-mini` 的普通文字、表格和伪代码三种来源各通过解释和判分。6 次结果均为 `VERIFIED_SOURCE_REFERENCES`。3 条拒答路径共 0 次模型调用。 |
| Staging HTTP | 真实数据库链路通过，`temporaryUsersCleaned: true`。 |
| `npm test` | 退出 0，30 个顶层 npm 测试子任务通过，Phase 3 为 39/39。 |
| `npm run build` | 退出 0，部署资产预检、Prisma 客户端生成和生产索引只读核验通过，两份生产索引各自的 SHA-256 与构建前一致。 |
| Preview `vercel build` | 当轮 `vercel whoami` 退出 1 并提示登录。登录后的包体积修复与复测见下一节。 |

## 2026-12-04 Preview 函数包复测

`npx --yes vercel@latest build -y` 以 Preview 目标完成，退出码为 0。`api/index.js` 的 `excludeFiles` 将 `public/` 和 `data/` 排除出函数自动追踪，`includeFiles` 明确装入运行资产。静态输出继续来自 `public/`。

函数大小按 `api/index.func` 实体文件与 `.vc-config.json` 的 `filePathMap` 源文件分别求和，再相加。下表全部为文件实际字节数。

| 项目 | 修复前 | 修复后 |
| --- | ---: | ---: |
| 函数实体文件数 | 997 | 204 |
| 函数实体字节 | 494,805,302 | 21,093,180 |
| 映射文件数 | 268 | 270 |
| 映射文件字节 | 42,483,238 | 42,595,249 |
| 函数合计字节 | 537,288,540 | 63,688,429 |
| 函数实体 `public/` | 426,032,473 | 0 |
| 函数实体 `data/` | 47,679,813 | 0 |
| 静态文件数 | 688 | 688 |
| 静态字节 | 426,032,473 | 426,032,473 |

修复后比 250,000,000 字节上限低 186,311,571 字节。793 个实体路径已移除，映射增加共享数据 JS 和撤题记录，函数中的 `public/` 和 `data/` 仅保留三项运行文件。静态输出的 688 个路径、字节数和逐文件 SHA-256 与重建前及仓库 `public/` 一致，包含 664 份 PDF。前后清单及移除路径保存在本地 `output/phase3-verification/vercel-preview-bundle-before.json` 和 `vercel-preview-bundle-after.json`。 [Vercel 函数大小限制](https://vercel.com/docs/functions/limitations#bundle-size-limits)

266 个 RAG 文件、生产题目索引、R6 基线、撤题记录、共享数据 JS、API 入口、服务端源码和 Prisma 客户端均已核验。RAG 清单列出的 265 个文件逐一匹配声明的字节数和 SHA-256。在独立临时目录还原实体文件及映射后，由打包的 `api/index.js` 提供的 `/api/health` 和 `/api/content` 都返回 200。本机引擎加载、1,690 题 RAG 索引、撤题记录和一幅精确裁图的读取均通过。

构建警告确认项目设置为 Node `24.x`，`package.json` 的 `>=18` 范围使 Vercel 选择 `nodejs26.x`。本轮记录此行为并沿用仓库现有 Node 版本约束。该轮 Preview 元数据为 `arm64`，本机产物当时仅包含 macOS 的 Mach-O Prisma 引擎。本机加载使用 Node `v24.18.0`。Linux 引擎补齐结果见下一节。 [Vercel Node 版本选择](https://vercel.com/docs/functions/runtimes/node-js/node-js-versions#version-overrides-in-packagejson) · [本机原生依赖限制](https://vercel.com/docs/build-output-api#known-limitations)

## 2026-12-04 Prisma Linux 引擎补齐与 Staging 复测

`prisma/schema.prisma` 的客户端生成器现在包含 `native`、`rhel-openssl-3.0.x` 和 `linux-arm64-openssl-3.0.x`。RHEL 目标覆盖 Linux x86_64。当前 Preview 函数的元数据标为 `arm64`，由 Linux arm64 目标提供匹配的引擎。生成器以外的 schema 字节与基线相同，SQL 迁移差异为空。

`prisma format`、`prisma validate`、`npm run db:generate` 和 `npx --yes vercel@latest build -y` 均退出 0。打包 schema 与仓库 schema 的 SHA-256 一致，三个引擎均为 `api/index.func/node_modules/.prisma/client/` 下的实体文件。逐个重算 SHA-256 后与宿主生成文件一致。

| 实体引擎文件 | 格式和架构 | 字节 |
| --- | --- | ---: |
| `libquery_engine-darwin-arm64.dylib.node` | Mach-O arm64 | 19,356,128 |
| `libquery_engine-rhel-openssl-3.0.x.so.node` | Linux ELF x86_64 | 17,547,808 |
| `libquery_engine-linux-arm64-openssl-3.0.x.so.node` | Linux ELF AArch64 | 15,606,128 |

| 指标 | 本轮改动前实测 | 补齐引擎后 |
| --- | ---: | ---: |
| 函数实体 | 267 个 / 21,488,202 字节 | 258 个 / 54,473,280 字节 |
| `filePathMap` | 270 个 / 42,595,249 字节 | 270 个 / 42,595,249 字节 |
| 函数合计 | 64,083,451 字节 | 97,068,529 字节 |
| 静态文件 | 688 个 / 426,032,473 字节 | 688 个 / 426,032,473 字节 |

修复后距 250,000,000 字节上限仍有 152,931,471 字节。本轮改动前与上一轮记录的 63,688,429 字节之间相差 395,022 字节，来自本轮基准中额外追踪的 63 个 `pdf-lib/cjs` 文件。10 项必需资产和全部 266 个 RAG 文件已核验，静态产物逐路径、字节数和 SHA-256 与重建前和仓库 `public/` 一致。脱敏清单和引擎证据保存在本地 `output/phase3-verification/`，文件名前缀为 `vercel-preview-prisma-`。

现有 `engines.node: ">=18"` 仍使 Preview 选择 `nodejs26.x`，项目配置显示 `24.x`。两个 Linux ELF 分别与目标架构相符，均导出 `napi_register_module_v1` 并链接 `libssl.so.3` 和 `libcrypto.so.3`。打包的 API 与 macOS 原生引擎在本机 Node v24.18.0 和 v26.14.0 的独立目录均可加载，两个版本下 `/api/health` 和 `/api/content` 均返回 200。Linux 核验覆盖实际打包字节、架构和 ABI，正式发布目标上的 Linux 进程加载仍待确认。 [Prisma AWS 引擎目标](https://www.prisma.io/docs/orm/v6/prisma-client/deployment/caveats-when-deploying-to-aws-platforms) · [Node-API ABI](https://nodejs.org/api/n-api.html#implications-of-abi-stability) · [Vercel 构建镜像](https://vercel.com/docs/builds/build-image)

| 门禁复测 | 实测结果 |
| --- | --- |
| `npm test` | 退出 0，30 个顶层 npm 测试子任务通过，Phase 3 为 39/39。 |
| `npm run build` | 退出 0，部署包预检、Prisma 生成和索引只读核验通过。 |
| `npm run verify:env -- --mode staging-rehearsal` | 退出 0，15/15 PASS。 |
| `npm run verify:staging` | 退出 0，迁移应用、迁移状态、schema 一致性、数据库演练、真实 OpenAI 和 Staging HTTP 均通过。六个模型结果通过来源核验，三条拒答共零次模型调用，临时用户已清理。 |

### 2026-12-06 提交前 Preview 复核

现存 Preview 产物的全部实体文件为 55,316,758 字节，`filePathMap` 为 42,595,249 字节，合计 97,912,007 字节。筛除 `node_modules/` 下 174 个带副本后缀的文件后，实体为 54,247,940 字节，合计 96,843,189 字节。容量门槛采用包含全部文件的数值，仍低于 250,000,000 字节。三份 Prisma 引擎仍在包内，688 个静态文件逐一与上一份清单匹配。上述两组实测保留各自统计范围。

## 2026-12-06 Human Gate #3 生产发布

仓库所有者已在会话中批准正式发布。运行代码绑定到提交 `1abfccef0f6feb3f6376f92a5c281832246512ec`。本机生产预检 8/8 通过，Vercel Production 已只读复核全部 8 个变量名。

| 门禁 | 已核验结果 |
| --- | --- |
| Neon 生产备份 | `br-silent-fog-avglbx9u` 的上线前快照 `pre-phase3-release` 已确认，快照 ID 为 `snap-sparkling-cherry-avxqmsj2`，创建于 2026-12-06T20:31:58Z。生产分支的恢复保留期为 6 小时。 |
| 数据库迁移 | `20260728133000_production_baseline` 和 `20260729152000_billing_event_ledger_extension` 已应用。迁移状态同步，Prisma schema 零差异。 |
| Production 预构建 | `vercel build --prod` 退出 0。206 个实体文件为 54,247,940 字节，270 个映射文件为 42,595,249 字节，合计 96,843,189 字节。 |
| 生产产物 | Node.js 26.x arm64，两种 Linux Prisma 引擎均为包内实体文件。10 项必需运行资产、266 个 RAG 文件和 688 个静态文件均通过完整性验证。 |
| Vercel 发布 | `vercel deploy --prebuilt --prod` 退出 0。新部署 `dpl_DCTYdH4FRwKp9tFRptEXGS4G3sa8` 为 Ready，正式域名已从 `dpl_9MAh9JKx9NXVXZTjwy6NshGjAQkJ` 切到新部署。 |
| 线上验收 | 10/10 PASS。健康检查 200，首页、JS 和 CSS 逐字节一致，匿名搜索、登录态搜索、题目查看、撤题标识及拒绝判分通过。真实判分得 3/3，8 条引用均与正式来源原文、页码和 PDF 哈希相符。 |
| 验收数据清理 | 已注销测试会话，并核验本轮唯一临时账号及其测试记录已清理。 |

[正式站点](https://paperlens.eu.cc) · [本次 Vercel 部署](https://project-01-caie-cs-paper-checklist-gw52-9xidkrk13.vercel.app)

## 生产发布步骤

1. 在确认的生产配置中运行 `npm run verify:env -- --mode production-preflight`。使用经核验的 Production 目标预构建产物。需重新构建时，获批后本地运行 `vercel build --prod`，再核验该函数包的完整体积和文件清单。
2. 在核验生产库身份后运行 `npm run db:deploy`。确认迁移成功且状态同步。
3. 发布已核验的产物，运行 `vercel deploy --prebuilt --prod`。随后检查生产域名的 `/api/health`，并核对搜索、题目查看、撤题和来源引用。 [Vercel 预构建部署说明](https://vercel.com/docs/cli/deploy#prebuilt)

## Human Gate #3 验收项

- [x] 在含完整派生索引的环境完成本机 Preview 构建，核对函数包体积与原卷静态路径。
- [x] 核验本机 Preview 函数包中的两种 Linux Prisma 原生引擎、目标架构、动态依赖和体积。
- [x] 在 Vercel Production 上通过数据库支持的注册、会话、搜索和临时账号清理检查，验证已部署的 Linux Prisma 运行链路。
- [x] 以独立配置在隔离 Neon 测试分支运行 `npm run verify:staging`，六步全部通过。
- [x] 生产配置的 `SESSION_SECRET` 通过长度验证，线上会话 Cookie 具备 `HttpOnly` 和 `Secure` 属性。
- [x] 以隔离环境中的授权凭据运行实际 OpenAI 抽测，六个结果通过来源核验。
- [x] 生产 `PUBLIC_BASE_URL` 使用正式 HTTPS 域名，线上同源会话和功能验收通过。跨站请求拦截由既有回归覆盖。
- [x] Human Gate #3 已批准。已在确认的 Neon 生产分支执行 `npm run db:deploy`，迁移同步且 schema 零差异。

## 变更清单

- 索引生成与检索：[build-production-rag-index.js](../scripts/build-production-rag-index.js)、[部署包预检](../scripts/verify-production-deployment-bundle.js)、[productionRagIndex.js](../src/retrieval/productionRagIndex.js)、[hybridRetriever.js](../src/retrieval/hybridRetriever.js)
- 后端与发布配置：[server.js](../server.js)、[groundedQuestionProvider.js](../src/server/groundedQuestionProvider.js)、[来源核验](../src/retrieval/groundedQuestionReview.js)、[手动 OpenAI 抽测](../scripts/verify-live-openai-grounding.js)、[vercel.json](../vercel.json)、[.env.example](../.env.example)、[.gitignore](../.gitignore)、[package.json](../package.json)
- Staging：[环境模板](../.env.staging.example)、[只读配置预检](../scripts/verify-phase3-env.js)、[受控编排](../scripts/run-phase3-staging-verification.js)、[HTTP 冒烟](../scripts/verify-phase3-staging-http.js)
- 前端：[index.html](../public/index.html)、[app.js](../public/app.js)、[styles.css](../public/styles.css)、[paperlens-data.js](../public/assets/paperlens-data.js)
- 回归：[生产索引](../tests/phase3-production-rag-index.test.js)、[逐字引文](../tests/phase3-live-openai-grounding.test.js)、[小问来源](../tests/phase2-projection-and-grounding.test.js)、[HTTP 与来源核验](../tests/phase3-grounded-server.test.js)、[前端](../tests/phase3-question-viewer-ui.test.js)、[真实 PostgreSQL](../tests/phase3-postgres-runtime.test.js)、[临时目标校验](../tests/ephemeral-database-target.test.js)、[临时目标校验助手](../tests/helpers/ephemeral-database-target.js)
