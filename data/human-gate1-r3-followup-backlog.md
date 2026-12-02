# Human Gate #1 R3 审校后续补修清单（暂存）

本文档汇总人工核对 [gate1-r3-review.html](../output/candidate-v2-r3/gate1-r3-review.html)（基线提交 `532a6926`，候选索引 [candidate-question-index.json](../output/candidate-v2-r3/candidate-question-index.json)）过程中记录的待优化项，按 **Phase 1 数据层补修** 与 **Phase 3 前端 UI 展示优化** 分类暂存，待全量 32 题人工抽检收口后统一安排实施。

---

## 一、Phase 1 后续解析补修（数据与结构层）

### 1. 表格单元格内换行区分：合并句中折行、保留分段/条目空隙
- **代表题目**：`9618-W24-QP-41-Q2`（R3 抽检第 19 题，`Horse` 类定义表，PDF 第 6 页）
- **定位文件**：[sourceLayoutRegions.js](../src/ingestion/sourceLayoutRegions.js#L234-L272)（`sortedCellRows` 与 `cellDisplay`）
- **对照样本**：[9618_w24_qp_41.pdf](../public/textbook_syllabus/pastpaper/caie-as-a-level-9618/2024%20Oct%20Nov/9618_w24_qp_41.pdf) 第 6 页
- **问题描述**：
  - 表格外普通正文在 [questionSlicer.js](../src/ingestion/questionSlicer.js#L1160-L1182) 已按 `wrapped_line_continuation` 合并成整段连续字符串，可随浏览器宽度自适应换行；
  - 但表格 `cellDisplay(items)` 目前只要两行垂直中心差大于 `4` pt 就无条件插入硬换行 `"\n"`，且未区分句中紧凑折行与条目间垂直空行。在 `Horse` 表格右栏（行 1 列 1）中，句中折行（如 `...the horse can` → `jump, for example 132`）实际垂直间距为 `-1.64 pt`，而三条属性描述之间的分隔空隙为 `11.36 / 11.37 pt`。当前存成全部单 `\n`，导致网页宽度变化时句中硬断行，同时三条描述之间的空行分隔丢失。
- **补修要求**：
  - 在表格单元格线性化时区分**真分段 / 独立声明行**与**句中自然折行**：
    1. 左栏属性/方法声明（如 `Name : STRING` / `MaxFenceHeight : INTEGER`）及存在明显垂直分段空隙的独立条目，保留换行，必要时保留空行分段（`\n\n` 或块级段落元数据）；
    2. 同一连续自然语言说明内部因 PDF 列宽造成的紧凑折行，合并为空格 `" "`，交由前端根据实际表格宽度自动换行。

### 2. 居中带框独立短块展示保真（如 `HeadPointer [ 6 ]`）
- **代表题目**：`9618-W22-QP-32-Q11`（R3 抽检第 7 题，PDF 第 10 页）
- **现状核查**：`parent.layoutBlocks` 已识别 `type: "code"`, `indentLevel: 8`, `bbox: { xMin: 241.03, yMin: 165.42, xMax: 340.55, yMax: 184.16 }`，文本为 `"                HeadPointer 6"`，但在流式预览里靠左显示且数值 `6` 外围的矢量矩形框未体现。
- **补修方向**：评估为高缩进/居中的独立带框标量示意补充居中与外框表达（或转入内嵌小组件渲染）。

*(注：`9618-S24-QP-21-Q5` PDF 第 10 页 `CASE` 赋值箭头视觉保真差异已单独记录在 [PAPERLENS_PHASE1_SEMANTIC_REVIEW.md](../docs/PAPERLENS_PHASE1_SEMANTIC_REVIEW.md#L329-L334)。)*

---

## 二、Phase 3 前端 UI / CSS 展示优化（纯展示层，无需重跑 Phase 1 数据解析）

### 3. 表格总宽限制（窄表不撑满）及单元格对齐、列宽比例还原
- **代表题目**：
  - `9618-S21-QP-11-Q1`（R3 抽检第 6 题，(a)(i) `Term / Pixel / File header` 表格，PDF 第 2 页）
  - `9618-W24-QP-41-Q2`（R3 抽检第 19 题，`Risk / Modifier` 窄表，PDF 第 9 页）
- **定位文件**：[build-human-gate1-r2.js](../scripts/build-human-gate1-r2.js#L150-L155) 与 [sourceLayoutRegions.js](../src/ingestion/sourceLayoutRegions.js#L279-L288)
- **问题描述**：
  1. 此前 CSS 硬编码 `table{border-collapse:collapse;width:100%;background:white}`，导致原卷仅占版心 ~54% 宽（`255.2 pt / 473.4 pt`）的 `Risk / Modifier` 窄表在网页端也被强制拉成 `100%` 满宽；
  2. `td,th{...;vertical-align:top;white-space:pre-line}` 使原卷中水平/垂直居中的单元格统一变成左上对齐；但 R4 新增 `cellAlignment` 只看外包框左右对称，又误把 `Horse` / `Board` 等多行长描述格与贴边满宽宣言格标成了居中；候选索引 `structures[].rows[].cells[]` 已保留 `bbox` 与表总宽 `sourceBbox`。
- **优化方向**：窄表按 `sourceBbox` 约束总宽并用 `<colgroup>` 保持列宽比例；仅当所有物理行各自对称居中且非贴边满宽内容时标 `textAlign: "center"`，多行说明与属性声明严格保持左对齐。

### 4. 代码与标识符采用 PDF 同款等宽机械衬线风格（**不加底色**）
- **代表题目**：`9618-W25-QP-43-Q1`、`9618-W22-QP-32-Q11`
- **现状核查**：
  - [9618_w25_qp_43.pdf](../public/textbook_syllabus/pastpaper/caie-as-a-level-9618/2025%20Oct%20Nov/9618_w25_qp_43.pdf) 第 2 页正文使用 `ArialMT` (11pt)，代码标识符与表头使用 `CourierNewPSMT` / `CourierNewPS-BoldMT` (11pt)；
  - 换用 `"Courier New", "Courier Prime", Courier, monospace` 后字体区隔度已足够；R4 试加的 `code{background:#eaf0f4;padding:0 .12em}` 在表格与灰底划除格内会产生违和白框补丁。
- **优化方向**：前端 CSS 将 `code, pre, .code-grid` 字体栈改为 `"Courier New", "Courier Prime", Courier, monospace`（自托管开源 `Courier Prime` 做移动端/Linux 兜底），**禁止给行内 `<code>` 加背景底色或边框**，纯靠等宽机械衬线字体与正文区隔。

### 5. 原卷小插图（如 Logic Gate）按真实比例限宽，禁止被 `width: 100%` 硬拉伸
- **代表题目**：`0478-W19-QP-11-Q7`（R3 抽检第 27 题，第 9 页 OR 门插图 `0478-W19-QP-11-Q7::PRINTED_REGION::9:2`）
- **定位文件**：[build-human-gate1-r2.js](../scripts/build-human-gate1-r2.js#L123) 与 [build-human-gate1-r2.js](../scripts/build-human-gate1-r2.js#L211-L212)
- **现状核查**：
  - 该插图在 PDF 原卷 `sourceBbox` 仅为 `172.7 pt × 47.55 pt`（`xMin: 96.45..269.15`），裁图 PNG 像素为 `440 × 128 px`；
  - 全局 CSS 写了 `img{display:block;width:100%;height:auto;background:white}`，导致右侧 `.candidate-figure` 小插图被迫撑满整栏宽度，既过大又因放大变糊（与第 10 页 `488.43 pt` 宽的通栏 `.drawing-answer` 画图作答区混用了同一策略）。
- **优化方向**：为 `.candidate-figure` 单独按原卷 `sourceBbox` 宽度计算显示上限（如 `width: min(100%, var(--pdf-width-px))`），使小插图保持原卷精巧比例与 2x Retina 锐利清晰度（不影响通栏大图、画图作答区或移动端自适应）；后续可按需对 `semanticKind === "LOGIC_GATE"` 补充矢量/轻卡片展示。

### 6. 二进制竖式计算（`.vertical-calculation`）紧凑按位对齐与进位输入优化
- **代表题目**：`0478-S25-QP-12-Q1` (`(e)`，节点 `0478-S25-QP-12-Q1-E::ARITHMETIC_WORKING::3`，PDF 第 3 页)
- **定位文件**：[build-human-gate1-r2.js](../scripts/build-human-gate1-r2.js#L168-L169) 与 [build-human-gate1-r2.js](../scripts/build-human-gate1-r2.js#L300-L301)
- **现状核查**：
  - [0478_s25_qp_12.pdf](../public/textbook_syllabus/pastpaper/caie-igcse-0478/2025-May-June/0478_s25_qp_12.pdf) 第 3 页原卷为紧凑型按位展开（`0 1 1 0 0 1 0 1`，约 `90 pt` 宽），横线仅覆盖数字区，下方留出进位与最终结果空间；
  - 现行 `.vertical-calculation` 硬设了 `max-width: 15em; text-align: right` 与 `ui-monospace, monospace`，导致算式右侧挤推、左侧悬空一条多余长横线、`<input>` 左对齐与上方比特位错位，且缺少 `"You must show all your working"` 的进位填写行。
- **优化方向**：
  1. 改用 `width: fit-content` 紧凑两列布局（左列固定 `+` 号、右列数字及横线贴紧算式宽度），统一使用 `"Courier New", "Courier Prime", Courier, monospace` 与均衡 `letter-spacing` 展开比特位；
  2. 答案框设置 `text-align: right` 及完全一致的字距（或 8 个按位对齐槽）确保输入严格逐位对齐；
  3. 增设轻量可选的 **Carry / Working 进位行**，支持完整书写过程分作答。

### 7. 伪代码填空槽（`.slot`）输入时横向自适应拉长且不换行
- **代表题目**：`9618-S25-QP-33-Q11` / `9618-S22-QP-32-Q8` 等伪代码行内作答槽题型
- **定位文件**：[build-human-gate1-r2.js](../scripts/build-human-gate1-r2.js#L89-L94) 与 [build-human-gate1-r2.js](../scripts/build-human-gate1-r2.js#L155-L167)
- **现状核查**：[第 93 行](../scripts/build-human-gate1-r2.js#L93) 将行内填空 `<input class="slot">` 写死为 `size="11"`，用户输入较长表达式或 `OUTPUT "..."` 语句时内容会被截断滚动。
- **优化方向**：保持 `.code-row` 的 `white-space: pre; min-width: max-content` 与外层 `.code-grid` `overflow: auto`（确保任何情况下绝对不转行），同时通过 CSS `field-sizing: content; min-width: 11ch` 搭配等宽 `input` 监听 `calc(Math.max(11, len + 1)ch + 16px)` 实现输入越长输入框横向越宽、超宽时优雅横向滚动。
