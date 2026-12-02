# Human Gate #1 R4 人工审核记录

人工抽检反馈已收齐，共 35 题（前 32 题沿用 R3 顺序，#33 为此前残余复核题 `9618-S24-QP-21-Q5`，#34–#35 为 R4 全库扫检样本）。对应候选索引 SHA-256 为 `f88c050c2ee52a8da160135e670d9e838ccbea2db823988b59f89958991036e8`，原始浏览器导出文件已同步归档至 [human-gate1-r4-local-review.json](human-gate1-r4-local-review.json)。

## 总体结论与进展对比

- **35 题裁决统计**（按导出文件原始字段）：`PASS` **31** 题（其中 **29 题**无任何差异、#32 `9618-S21-QP-41-Q1` 与 #33 `9618-S24-QP-21-Q5` 标为 `PASS` 并附合并/位置排板建议）、`FAIL` **2** 题（#26 `0478-W25-QP-22-Q5`、#34 `0478-S19-QP-21-Q5`）、`PENDING` **2** 题（#12 `0478-M19-QP-12-Q1`、#13 `0478-M19-QP-22-Q1`，均无差异备注，R2 与 R3 均已通过，待终检补勾确认）。
- **三轮收敛趋势**：R2（`2 / 27 PASS`） → R3（`20 / 32 PASS`） → R4（前 32 题 **`29 / 32 PASS`**，仅余 #26 一道 `FAIL` + 2 道未勾 `PENDING`；R3 全部 13 道差异题已有 **12 题**核验通过）。新增 3 题中 #33、#35 通过，#34 待修。
- **审核期间额外确认的 2 项视觉规范**：
  1. 行内 **`<code>` 不加浅灰蓝底色**（已切换 `Courier New` 后字体本身区分度已足够，底色在表格与划除格内形成白块补丁，影响阅读）；
  2. **`Horse` / `Board` 等多行或贴边表格段落不居中**（R4 `cellAlignment` 误把左右均紧贴边框的左对齐说明格标成 `textAlign: "center"`，应改回默认左对齐）。
- **Gate 状态**：Human Gate #1 进入最后一轮 **Phase 1 R5 精修收尾**，Phase 2 未启动，生产与线上索引未受影响。

[R4 抽检包](human-gate1-r4-spotcheck-packet.md) · [R4 离线图文对照](../output/candidate-v2-r4/gate1-r4-review.html) · [R3 后续清单](human-gate1-r3-followup-backlog.md) · [Phase 1 R5 收尾执行计划](../docs/PHASE1_R5_REMEDIATION_PLAN.md)

## 逐题记录（原文归档）

| 序号 | questionId | 导出裁决 | 复核备注与后续处理 |
| --- | --- | --- | --- |
| 01 | `0478-M19-QP-12-Q4` | PASS | — |
| 02 | `0478-S25-QP-23-Q3` | PASS | — |
| 03 | `9618-S24-QP-31-Q10` | PASS | — |
| 04 | `9618-S22-QP-32-Q8` | PASS | — |
| 05 | `0478-S25-QP-12-Q1` | PASS | — |
| 06 | `9618-S21-QP-11-Q1` | PASS | — |
| 07 | `9618-W22-QP-32-Q11` | PASS | 另记录：去掉 `<code>` 浅灰蓝底色（#155 CSS 规则）。 |
| 08 | `9618-S25-QP-33-Q11` | PASS | — |
| 09 | `0478-W22-QP-23-Q2` | PASS | — |
| 10 | `0478-M22-QP-22-Q2` | PASS | — |
| 11 | `0478-W19-QP-21-Q1` | PASS | — |
| 12 | `0478-M19-QP-12-Q1` | PENDING | 备注为空；R2/R3 均已通过，R5 抽检复核补勾。 |
| 13 | `0478-M19-QP-22-Q1` | PENDING | 备注为空；R2/R3 均已通过，R5 抽检复核补勾。 |
| 14 | `0478-S24-QP-23-Q8` | PASS | — |
| 15 | `0478-W25-QP-23-Q4` | PASS | — |
| 16 | `9618-S22-QP-32-Q4` | PASS | — |
| 17 | `9618-S23-QP-31-Q6` | PASS | — |
| 18 | `9618-W25-QP-43-Q1` | PASS | 另注：受全局 `cellAlignment` 与 `<code>` 底色修复联动改善（`Board` 表格不误居中、表格内 `<code>` 无底色）。 |
| 19 | `9618-W24-QP-41-Q2` | PASS | 另记录：`Horse` 类定义表右侧说明及左侧属性声明不要居中（恢复左对齐，同时 `<code>` 去掉底色）。 |
| 20 | `0478-S24-QP-21-Q6` | PASS | — |
| 21 | `0478-S19-QP-11-Q8` | PASS | — |
| 22 | `0478-S19-QP-21-Q1` | PASS | — |
| 23 | `0478-S19-QP-22-Q1` | PASS | — |
| 24 | `0478-W22-QP-21-Q2` | PASS | — |
| 25 | `0478-S19-QP-12-Q6` | PASS | — |
| 26 | `0478-W25-QP-22-Q5` | FAIL | `CodeStore[]` 的等宽格式不对（`AllAndNone` 未识别等宽字符）；(c) `Write the pseudocode required to declare and initialise the array CodeStore[]` 与 `You do need to declare any variables used.` 之间没有换行。 |
| 27 | `0478-W19-QP-11-Q7` | PASS | — |
| 28 | `0478-S20-QP-11-Q9` | PASS | — |
| 29 | `0478-S20-QP-21-Q4` | PASS | — |
| 30 | `0478-W20-QP-21-Q3` | PASS | — |
| 31 | `0478-M25-QP-22-Q7` | PASS | — |
| 32 | `9618-S21-QP-41-Q1` | PASS（附建议） | `emptyList 5` 应该和 `startPointer 0` 放在一起（同组展示在表格上方）。 |
| 33 | `9618-S24-QP-21-Q5` | PASS（附建议） | `PROCEDURE Process(Format: STRING) ... ENDPROCEDURE` 应是一整个连续代码块，不应按内部 `blockIndex` 拆分成多个独立框。 |
| 34 | `0478-S19-QP-21-Q5` | FAIL | (c)/(d) QBE 网格外左侧行标签 `Field: / Table: / Sort: / Show: / Criteria: / or:` 位置不对，应嵌入表格左侧（且 (d) 空白 QBE 网格应建成表格，否则同时牵连题干缩进偏差）；`Criteria:` 不是代码，不应单独划分成代码块。 |
| 35 | `0478-W19-QP-12-Q9` | PASS | — |
