# PaperLens 每周进展 — 2026-12-21

统计区间：2026-12-14 00:00 至 2026-12-21 17:02，America/Los_Angeles。

本周共有 10 项应用提交，重点是复习内容、答题反馈、提示覆盖、检索和支持功能。检查时远端 `main`、远端 `codex/paperlens-ui-redesign` 和本地 HEAD 均为 `529ce72774e4eafc53e1f44eaa42e00a50146427`，以下已提交成果均已同步到 GitHub。

## 本周完成

- **学习进度与复习体验。** `296eb42d` 调整旧判分失效、自评与掌握度区分、跨标签页进度、按账号隔离搜索历史、AI Coach 额度结算，以及错题和每日复习入口；同步更新 2026 syllabus 笔记与题目到 section 的映射。`189342fa` 将首页默认工作区设为 Checklist & Notes，并保持导航、历史回退与直接搜索链接一致。
- **74 节复习笔记重建。** `5bdd9210` 将 0478、9618 的全部 74 节笔记组织为流程、对比、例题与步骤等学习块，保留 30 张考试练习卡的原有渲染路径，并补充内容、覆盖率和加载回归测试。
- **免费答题检查与反馈提速。** `a2d73c2b` 为具备来源证据的短答案和二进制演算提供本地检查，按需生成详细讲解；将分数、下一步建议和去重后的来源链接集中展示，并保留复习历史。
- **4,966 条预生成练习提示。** `529ce727` 提供绑定官方评分依据的提示，不消耗 AI 额度；详细解题步骤仍按需获取。测试声明提示库覆盖 0478 的 2,143 个范围和 9618 的 2,823 个范围，并校验已审核的首批 40 条提示不变。另修复访客登录提示前残留的题目加载文案。
- **检索召回和排序。** `cfc81f39` 支持 page table、structure chart、transition diagram 的单复数以及 SJF/shortest job first 别名。`87aaf1ab` 进一步调整词形、短语排序和小问选择。
- **来源引用与判分。** `f0201bb6` 限制引用枚举为 schema 安全的精确来源片段，无有效引用时在预留额度前失败；完善等价答案、独立得分步骤和最终封顶分数一致性，并覆盖引号、反斜杠和 Unicode 边界等回归场景。
- **账户支持和题目问题上报。** `7b47b3c8` 增加人工账户支持和针对具体小问的来源核验报告，包含预览、授权校验、限流与 `SupportRequest` 持久化及迁移文件。提交迁移文件不等于本次已验证生产迁移执行。
- **可复现 CI 和发布资产。** `086e17e1` 使用 Node 24 与固定 PDF 依赖，完善 Git-only checkout 的测试边界及受控资产打包、恢复和发布说明。`87aaf1ab` 增加独立依赖就绪检查、登录/注册静态路由，并修复指向本地输出的审核链接。

## 已核验的验证状态

- [documentation-validation 工作流](https://github.com/Ameliaaa1/Project_01CAIE_CS_Paper_Checklist/actions/runs/50126279939/job/154561365877)：GitHub 返回 `success`。已提交工作流包含文档验证器测试、全量文档验证和 `npm test`；本结论针对 GitHub CI 环境。
- [Vercel 状态](https://vercel.com/amelias-projects-523457ed/project-01-caie-cs-paper-checklist-gw52/AC7m4sydG3uZFV1qA6W3QR1kVCBu)：GitHub commit status 为 `success`；Vercel Preview Comments check 也为 `success`。这不单独证明正式域名已切换到该版本或全部线上功能通过验收。
- 本次周报读取提交说明、代码/测试范围、工作流和远端状态，未重新运行构建、测试、数据库迁移、真实模型调用或生产部署。

## 仍在进行

主工作区有 10 个已跟踪文件修改，另有 `practiceExplanations.js`、`practice-explanations.v1.json` 及其测试等未跟踪文件，涉及练习详细讲解和部署资产检查。这些改动尚未提交，未计入上述交付或 CI 结论。产品/UI 文档和人工审核文件也存在未跟踪版本。

后续需核验并提交练习讲解改动，按既有流程验证受控资产、数据库迁移和线上体验。此前周报中尚未推送的 12 月初体验改动，现已被当前 `main` 的后续历史包含；不在本周重复计为新成果。

## 提交证据

- [本周最终提交与提示实现](https://github.com/Ameliaaa1/Project_01CAIE_CS_Paper_Checklist/commit/529ce72774e4eafc53e1f44eaa42e00a50146427)
- [本地答题检查与反馈](https://github.com/Ameliaaa1/Project_01CAIE_CS_Paper_Checklist/commit/a2d73c2b)
- [74 节笔记重建](https://github.com/Ameliaaa1/Project_01CAIE_CS_Paper_Checklist/commit/5bdd9210)
- [账户支持与问题报告](https://github.com/Ameliaaa1/Project_01CAIE_CS_Paper_Checklist/commit/7b47b3c8)
- [可复现 CI 与受控资产](https://github.com/Ameliaaa1/Project_01CAIE_CS_Paper_Checklist/commit/086e17e1)

本次自动化只将本周报提交到既有周报分支 `chore/repository-file-inventory-2026-07-28`。
