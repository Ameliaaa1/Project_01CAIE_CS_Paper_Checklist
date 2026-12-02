# Human Gate #1 R3 人工审核记录

人工抽检反馈已收齐，共 32 题（前 27 题沿用 R2 原抽检顺序，后 5 题为 R3 新增案外样本）。对应候选索引 SHA-256 为 `0d53adca61060a3d06fb0e8869dfc7331fd4eb0e6a59cf1a492576d39d91fda5`，原始浏览器导出文件已同步归档至 [human-gate1-r3-local-review.json](human-gate1-r3-local-review.json)。

## 总体结论与进度对比

- **32 题裁决统计**（按导出文件原始字段）：`PASS` **20** 题（其中 19 题无任何差异、#31 `0478-M25-QP-22-Q7` 标注 `PASS` 并附两处加粗遗漏说明）、`FAIL` **11** 题、`PENDING` **1** 题（#26 `0478-W25-QP-22-Q5` 未选裁决但附有 `(a)`/`(c)` 三处实质差异，按待修未通过项处理）。合计 **19 题完全无误通过、1 题仅轻微加粗提示、12 题存在实质结构/排版待修项**。
- **对比 R2 进展（同口径前 27 题）**：从 R2 的 **2 / 27 通过** 提升至 R3 的 **17 / 27 `PASS`**（`+15` 题完全通过，余 `9 FAIL / 1 PENDING`）。全部流程图、语法图、预发材料布局及带行号伪代码缩进与填空槽已通过本轮人工核验；新增 5 道案外题（#28–#32）为 **3 `PASS` / 2 `FAIL`**。
- **Gate 状态**：Human Gate #1 保持待批准（进入 Phase 1 R4 补修），Phase 2 未启动，线上与生产索引未受影响。

[R3 抽检包](human-gate1-r3-spotcheck-packet.md) · [R3 离线图文对照](../output/candidate-v2-r3/gate1-r3-review.html) · [R3 后续排版与表格清单](human-gate1-r3-followup-backlog.md) · [Phase 1 R4 补修执行计划](../docs/PHASE1_R4_REMEDIATION_PLAN.md)

## 确认边界规则（审校定稿补充）

1. **`9618-S21-QP-41-Q1` 第 2 页开头通用提示**：PDF 第 2 页在题号 `1` 之前印有 `A source file is used to answer question 3. The file is called TreasureChestData.txt`（[9618_s21_qp_41.pdf](../public/textbook_syllabus/pastpaper/caie-as-a-level-9618/2021%20May%20June/9618_s21_qp_41.pdf) 第 2 页）。已确认该句明确服务于 **Question 3**，**不应**混入 Q1 题干；R3 未收入 Q1 属于正确过滤，可在 R4 预览对照中说明或裁剪页首公共 rubric 避免歧义。
2. **`0478-M19-QP-12-Q4` (c) 等“前置背景段”展示位置**：原卷第 6 页中 `Darius is sending several programs that he has created to his friend Selma.` 物理坐标印在 `(c)` 之前（位于 `(b)` 结尾之后）。由于小问标题带有顶部分隔横线，放到 `<h4>(c)</h4>` 之前会导致视觉归属到 `(b)` 末尾。已确认统一展示规则：**前分问结束后、语义属于下一分问（此处为 `(c)`）的背景引入句，应放到对应小问题号下方展示**。

## 逐题记录（原文归档）

| 序号 | questionId | 导出裁决 | 复核备注与差异定位 |
| --- | --- | --- | --- |
| 01 | `0478-M19-QP-12-Q4` | FAIL | c 问 `Darius is sending several programs that he has created to his friend Selma.` 被放在了 b 问最后，应该放在 c 问分隔线下/c 问开场位置。 |
| 02 | `0478-S25-QP-23-Q3` | FAIL | `Identify the line numbers of four errors in the pseudocode and suggest a correction for each error.` 属于 a 问的题干（不应放在 a 题号前），同时 `four` 没有加粗。`The swap section in lines 11 to 13 of the existing code are to be changed to a call statement for a procedure. This procedure will include two parameters representing the indexes of the array elements to be swapped.` 属于 b 问的题干，不应放在 a 问最后。 |
| 03 | `9618-S24-QP-31-Q10` | PASS | — |
| 04 | `9618-S22-QP-32-Q8` | PASS | — |
| 05 | `0478-S25-QP-12-Q1` | FAIL | `The hexadecimal numbers 35 and 8AD are converted to binary numbers to be stored in the RAM.` 属于 d 问，不应放在 d 题号前面。g 问的 `Working space` 应识别为草稿区（不计分）。 |
| 06 | `9618-S21-QP-11-Q1` | PASS | 内容通过（另在 [后续清单](human-gate1-r3-followup-backlog.md#L32-L40) 记录表格居中对齐 UI 优化）。 |
| 07 | `9618-W22-QP-32-Q11` | PASS | 内容通过（另在 [后续清单](human-gate1-r3-followup-backlog.md#L22-L26) 记录 `HeadPointer [ 6 ]` 居中盒装表现增强）。 |
| 08 | `9618-S25-QP-33-Q11` | PASS | — |
| 09 | `0478-W22-QP-23-Q2` | PASS | — |
| 10 | `0478-M22-QP-22-Q2` | FAIL | `Write the extra pseudocode statements that are needed to count and output the number of students under the age of 7. Use the variable CountUnder7; assume CountUnder7 has already been set to zero.` 应该属于 b 问，不应出现在 b 题号前。 |
| 11 | `0478-W19-QP-21-Q1` | PASS | — |
| 12 | `0478-M19-QP-12-Q1` | PASS | — |
| 13 | `0478-M19-QP-22-Q1` | PASS | — |
| 14 | `0478-S24-QP-23-Q8` | FAIL | `Complete the SQL statement to display only the ID and model of all the aircraft that are airworthy.` 属于 c 问题干，不应出现在 c 题号前。 |
| 15 | `0478-W25-QP-23-Q4` | FAIL | c 问的 `not` 和 `X` 没有加粗。 |
| 16 | `9618-S22-QP-32-Q4` | PASS | — |
| 17 | `9618-S23-QP-31-Q6` | PASS | — |
| 18 | `9618-W25-QP-43-Q1` | FAIL | `has Code = "-" and Value = 0` 不是独立代码，不应单独切出代码块；b 问表格内容换行不对（`and Value = 0` 不应单独一行）；`The method DisplayBoard() outputs the Code of each BoardObject stored in TheBoard using GetCode()` 应属于 (b)(iv) 题干，不应在 iv 前面；(b)(iv) 示例矩阵输出前每行不应该有列表圆点（且源码剥离了行首 `-`）；`The table gives the row and column position on the board to store each of the five objects created in part 1(a)(iii).` 应属于 (c)(i) 题干，不应在 c 题号前。（另已登记 [Courier New 字体展示优化](human-gate1-r3-followup-backlog.md#L42-L47)）。 |
| 19 | `9618-W24-QP-41-Q2` | FAIL | `The get methods GetName() and GetMaxFenceHeight() each return the relevant attribute.` 属于 (a)(ii) 题干，不应在题号前；`The class Fence stores data about the fences. Each fence has a height in cm and a risk number.` 属于 (c) 题干；`The array Course stores four Fence objects. The user inputs the height and risk for each fence, and these are validated before each fence is created.` 属于 (c)(ii) 题干，不应在 ii 题号前。（另已登记 [Horse 表格句中折行与空行区分](human-gate1-r3-followup-backlog.md#L9-L20) 及 [Risk/Modifier 窄表限宽](human-gate1-r3-followup-backlog.md#L32-L40)）。 |
| 20 | `0478-S24-QP-21-Q6` | PASS | — |
| 21 | `0478-S19-QP-11-Q8` | PASS | — |
| 22 | `0478-S19-QP-21-Q1` | PASS | — |
| 23 | `0478-S19-QP-22-Q1` | PASS | — |
| 24 | `0478-W22-QP-21-Q2` | PASS | — |
| 25 | `0478-S19-QP-12-Q6` | PASS | — |
| 26 | `0478-W25-QP-22-Q5` | PENDING（按待修处理） | `The first data row of the trace table shows the values currently stored in CodeStore[] Complete the trace table for the algorithm, using the input data:` 属于 (a) 题干，不应在 a 题号前，同时两句之间缺少换行；`The algorithm on page 6 requires the array CodeStore[] to be declared as a one-dimensional (1D) string array with six elements that are initially set to the null string "".` 属于 (c) 题干，不应在 c 题号前。 |
| 27 | `0478-W19-QP-11-Q7` | FAIL | (c) 问的报警布尔条件与居中 `or`（`The alarm will sound when: ... or ...`）缺少缩进层次。（另已登记 [Logic Gate 小插图按源宽限宽](human-gate1-r3-followup-backlog.md#L49-L55)）。 |
| 28 | `0478-S20-QP-11-Q9` | FAIL | (d)(ii) 第 11 页 `Working space` 后的四行应识别为草稿区（不计分）。 |
| 29 | `0478-S20-QP-21-Q4` | PASS | — |
| 30 | `0478-W20-QP-21-Q3` | PASS | — |
| 31 | `0478-M25-QP-22-Q7` | PASS（附说明） | 整体结构通过；另记录两处加粗丢失：(b) 问 `page 6` 没有加粗、(c)(ii) `one` 没有加粗。 |
| 32 | `9618-S21-QP-41-Q1` | FAIL | 第 2 页表格格式错乱（无框 `Index` 列与 `data / nextNode` 错位、首行数据误成表头）、`startPointer [0]` 与 `emptyList [5]` 两个方框展示不对，且表格下方 `CODE_FLOW` 又重复吐出了表格内容；`The procedure outputNodes() takes the array and startPointer as parameters. The procedure outputs the data from the linked list by following the nextNode values.` 属于 (c) 题干不应在 c 题号前。（备注所提开头 `TreasureChestData.txt` 句经核对属于 Q3 通用说明，确认不归入 Q1）。 |
