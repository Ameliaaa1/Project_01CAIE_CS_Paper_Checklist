# PaperLens 每周进展 — 2026-12-07

统计区间：2026-11-30 00:00 至 2026-12-07 01:15，America/Los_Angeles。

本周主线从语料修复推进到人工审批、生产发布，再进入练习体验改进。本次检查读取了本地提交、阶段审核文档和 GitHub 远端分支；以下测试和上线结果来自已提交的历史记录，本次周报任务未重新执行测试、数据库迁移或部署。

## 已完成并同步 GitHub

- **Phase 0 整合。** `a7ab8307` 保存整合前备份，`b39b6199` 汇总数据库加固、检索、导入和 PDF 语料工作。
- **Phase 1 语料验证和 Gate 1 冻结。** 修复来源所有权、小问边界、伪代码、跨题上下文、字体字形和 PDF 阅读顺序。12 月 1 日以 `40fd63a0` 冻结 R5：阶段审核文档记录 216/216 QP 验证通过、37 项 R5 人工抽查通过，Human Gate 1 获批。
- **Phase 2 评分表与检索审核。** 12 月 3 日以 `7ab4a7c3` 冻结 R6。已提交审核记录覆盖 216 份评分表、1,690 道题和 5,180 个评估范围，解决 14 项旧版未匹配条目；74/74 项离线审核通过。60 条查询的混合检索 Recall@10 为 0.758，MRR@10 为 0.954，nDCG@10 为 0.708；讲解引用 60/60 核验，判分引用 56/60 核验，另 4 项图形评分表按策略拒答。Human Gate 2 已获批。
- **Phase 3 生产 RAG 与应用集成。** `f9d18578` 和 `1abfccef` 实现生产派生索引、官方来源约束讲解与判分、题目查看、9618 A2 支持、数据库及 Staging 验证。发布记录记载 30 个顶层测试任务通过、Phase 3 为 39/39；隔离 Staging 的迁移、schema、数据库演练、真实 OpenAI 和 HTTP 流程全部通过。
- **Gate 3 正式发布。** 12 月 6 日的 `85568d64` 记录批准后发布：运行代码绑定 `1abfccef`，生产备份、两份数据库迁移和预构建完成，部署 Ready，线上验收 10/10 通过。记录包含真实判分 3/3、8 条引用与正式来源一致，以及临时测试账号清理。该结论来自发布文档，非本次独立线上复测。

证据入口：

- [Phase 1 审核](https://github.com/Ameliaaa1/Project_01CAIE_CS_Paper_Checklist/blob/85568d64/docs/PAPERLENS_PHASE1_SEMANTIC_REVIEW.md)
- [Phase 2 审核与冻结](https://github.com/Ameliaaa1/Project_01CAIE_CS_Paper_Checklist/blob/85568d64/docs/PAPERLENS_PHASE2_IMPLEMENTATION_PLAN.md)
- [Gate 3 生产发布记录](https://github.com/Ameliaaa1/Project_01CAIE_CS_Paper_Checklist/blob/85568d64/docs/PAPERLENS_PHASE3_HUMAN_GATE_REVIEW.md)

## 已在本地提交，尚未同步 GitHub

检查时本地 `codex/paperlens-phase1` 位于 `f6e9a99c`，远端同名分支位于 `85568d64`。以下四项改动尚未推送，不能视作已发布版本：

- `c465463e`：修复 Phase A 练习工作台，修改前端及对应 Staging HTTP 验证。
- `aabff811`：实现 Phase B 本地展示与发现，新增候选构建、题目 section 索引和检索集成，并补充相关测试。
- `a1b619b8`：修复登录后的练习和试用访问，涉及认证页面、前端状态、后端访问流程及回归测试。
- `f6e9a99c`：统一导航与历年试卷入口，调整页面、交互和样式。

本次仅核对上述提交及文件范围，未据此宣称测试通过或生产上线。主工作区另有未跟踪的产品/UI 文档、人工审核文件和缓存，未归入已完成交付。

## GitHub 状态与后续

检查时远端 `main` 仍为 `98204193`（11 月 17 日的 PR #18），本周无新的已合并 PR；本周阶段成果位于远端 `codex/paperlens-phase1`。因此需区分 GitHub 分支同步、合并主线和独立生产部署。

后续优先验证上述四项本地体验改动，再按项目发布流程推进分支同步和发布。Gate 4 支付与公开商业发布未在本周证据中确认完成。

本次自动化只提交本周报到既有周报分支 `chore/repository-file-inventory-2026-07-28`，不将尚待验证的应用改动混入周报提交。
