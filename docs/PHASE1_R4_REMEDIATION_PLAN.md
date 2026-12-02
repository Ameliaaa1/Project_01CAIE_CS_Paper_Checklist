# PaperLens Phase 1 R4 remediation plan

Status: `HISTORICAL`

Owner: Repository maintainers

Created at: `2026-12-02T05:32:00Z`

Authoritative scope: Phase 1 R4 semantic extraction, reading-order reconciliation and candidate preview remediation plan after Human Gate #1 R3 review.

Related documents:

- [PaperLens Phase 1 semantic review](PAPERLENS_PHASE1_SEMANTIC_REVIEW.md)
- [Streamlined execution plan](STREAMLINED_EXECUTION_PLAN.md)
- [R3 human review results](../data/human-gate1-r3-review-results.md)
- [R3 followup backlog](../data/human-gate1-r3-followup-backlog.md)

## Disposition

R4 execution and human-review evidence are preserved. The approved Phase 1 baseline is R5. See the [R5 closing plan](PHASE1_R5_REMEDIATION_PLAN.md).

## Scope and guardrails

1. Keep branch `codex/paperlens-phase1` (`532a6926` baseline) in **Human Gate #1 pending** state; do not start Phase 2 or alter protected production assets (`generated/production-question-index.json` or `public/assets/question-index.json`).
2. Read the exact archived human review data in [human-gate1-r3-review-results.json-export](../data/human-gate1-r3-local-review.json) and [human-gate1-r3-review-results.md](../data/human-gate1-r3-review-results.md), plus all UI/table items logged in [human-gate1-r3-followup-backlog.md](../data/human-gate1-r3-followup-backlog.md).
3. Emit R4 outputs under a clean versioned directory `output/candidate-v2-r4/` (including `candidate-question-index.json`, `candidate-question-store.json`, `candidate-rendering-integrity.json`, `gate1-r4-review.html`) plus `data/phase1-gate1-r4-final.json`, `data/phase1-gate1-r4-human-anchor-check.json`, `data/gate1-r4-corpus-audit-after.json`, `data/human-gate1-r4-spotcheck-packet.md`, and `data/human-gate1-r4-checklist.md`.
4. Preserve all 19 clean-passing R3 spot-check questions, all 10 `HR`/`HC` structural invariants, zero regression on R3 flowcharts/syntax-diagrams/pre-release materials, and resolve the residual `9618-S24-QP-21-Q5` page-10 note or keep documented fidelity checks explicit.

## Confirmed human boundary rules

1. **Q1 vs paper-level Q3 file notice (`9618-S21-QP-41-Q1`)**: On `9618_s21_qp_41.pdf` page 2 (`y = 237.2`), `A source file is used to answer question 3. The file is called TreasureChestData.txt` precedes question `1` as part of paper-front rubric and explicitly refers to Question 3. Do **not** merge it into Q1; ensure R4 preview crop or rubric boundary clarity makes Q1's start unambiguous.
2. **Transitional subpart intro placement (`0478-M19-QP-12-Q4 (c)`)**: On `0478_m19_qp_12.pdf` page 6, `Darius is sending several programs that he has created to his friend Selma.` prints immediately above `(c)` after `(b)` finishes on page 5. Placing it before `<h4>(c)</h4>` visually places it above `(c)`'s horizontal top border inside `(b)`'s footer. Bind completed-sibling transitional intro lines (or visually scope them under the target heading's section divider) so `(c)`'s intro clearly introduces `(c)` below the divider line.

## Engineering workstreams (root-cause fixes)

### 1. Heading vs multi-line first-paragraph `readingOrder` inversion (P0 · 8 R3 questions + corpus)

- **Observed failure cases**: `0478-S25-QP-23-Q3` (`(a)`, `(b)`), `0478-S25-QP-12-Q1` (`(d)`), `0478-M22-QP-22-Q2` (`(b)`), `0478-S24-QP-23-Q8` (`(c)`), `9618-W25-QP-43-Q1` (`(b)(iv)`, `(c)(i)`), `9618-W24-QP-41-Q2` (`(a)(ii)`, `(c)`, `(c)(ii)`), `0478-W25-QP-22-Q5` (`(a)`, `(c)`), `9618-S21-QP-41-Q1` (`(c)`).
- **Verified root cause**: In [candidateRenderingFlow.js](../src/ingestion/candidateRenderingFlow.js#L32-L35) and [readingOrder](../src/ingestion/candidateRenderingFlow.js#L306-L312), `inSameLine(a.bbox, b.bbox)` tests midpoint delta `<= 4 pt`. Multi-line paragraphs (`block.bbox`) have midpoints 6–15 pt lower than their single-line `(c)` heading badge, so `inSameLine` returns `false`; sorting falls back to `bbox.yMin`, where `0.1 pt` ascender variance (often monospace identifiers like `DisplayBoard()`, `Fence`, `CodeStore[]`) lifts the paragraph `yMin` above `heading` and even above `groupHeading`.
- **Required fix**:
  - Compare `heading` / `groupHeading` geometry against a block's **first physical line bbox** (or `trace[0]` top line), not the merged multi-line `block.bbox` vertical center; whenever a heading precedes content on the same top line (`xMin < lineXMin` and vertical overlap on that top line), force `groupHeading` -> `heading` -> body block order.
  - Enforce leaf ownership invariants in `renderedFlow`: body blocks owned exclusively by leaf `L` must never appear before `L`'s own `heading` (shared multi-subpart context stays directly under its parent `groupHeading`).
  - Add a full-corpus regression check ensuring zero cases across 1,690 questions emit a leaf-owned prompt paragraph immediately preceding its own `(a)`/`(i)`/`(b)` heading.

### 2. Bold detection in single-font `AllAndNone` 2025 PDFs (P0 · 3 R3 questions + all `AllAndNone` papers)

- **Observed failure cases**: `0478-S25-QP-23-Q3` (`four`), `0478-W25-QP-23-Q4` (`not`, `X`), `0478-M25-QP-22-Q7` (`page 6`, `one`).
- **Verified root cause**: 2025 RM Assessment `0478` PDFs embed a single `CIDFontType0` `/BaseFont/AllAndNone` (`flags = 4` across both regular and bold words, distinct CIDs in `ToUnicode` for identical characters). Ink pixel density confirms true visual bolding (`four`: 299 dark pixels vs `errors`: 251 dark pixels at `144 dpi`), invisible to font-name or PyMuPDF `flags` checks.
- **Required fix**:
  - In [tools/pdf_inspector/extract_text_blocks.py](../tools/pdf_inspector/extract_text_blocks.py) and [src/ingestion/pdfGeometry.js](../src/ingestion/pdfGeometry.js), derive `AllAndNone` bold emphasis directly from PDF evidence (either CFF CID outline / stroke thickness in the embedded font program or calibrated per-page/per-font-size glyph ink-density ratios per `(font, size)` comparing distinct CID glyphs against baseline regular glyphs).
  - Never guess bold by English keyword lists; verify high precision across sampled 2025 `0478` papers and `AllAndNone` headings/emphasis words.

### 3. Generalize `Working space` draft-region classification (P0 · 2 R3 questions + corpus)

- **Observed failure cases**: `0478-S25-QP-12-Q1` (`(g)` page 3), `0478-S20-QP-11-Q9` (`(d)(ii)` page 11).
- **Verified root cause**: [classifyWorkingSpace](../src/ingestion/candidatePresentationMetadata.js#L75-L102) rejects any `Working space` label that does not follow a same-page `[marks]` token preceded by scored answer lines. Both `S20-11-Q9 (d)(ii)` (no printed `[marks]` before `Working space`) and `S25-12-Q1 (g)` (`Working space  ......` inline-dotted prompt placed before `Two's complement... [2]`) are therefore misclassified as scored response areas.
- **Required fix**:
  - Recognize `^Working space\b` whether printed alone above dotted lines or inline with leading dots (`Working space  ......`), without requiring a preceding `[marks]` token on the same page.
  - Mark contiguous unmarked dotted lines immediately under `Working space` as `purpose: "working_space"` (`marks: null`) up to the next labeled answer field (e.g., `Two's complement...`), subpart heading, table, or `[marks]` terminator; preserve scored labels after `Working space` as normal scored response lines.

### 4. Text linearization, code-block classification and array/table deduplication (P0/P1 · `#18`, `#32`, `#19`, `#26`, `#27`)

- **4A · Preserve leading `"-"` on monospace matrix/output rows (`9618-W25-QP-43-Q1 (b)(iv)`)**:
  - In [questionSlicer.js](../src/ingestion/questionSlicer.js#L967-L985), never classify monospace rows like `- - - - - - - A - B` or `- C - - - - - - - -` as unordered `bullet` list items and never strip leading `"- "` (which deleted column 0 across all 10 matrix lines and corrupted row 2 into `C - - - - - - - -`). Restrict ASCII `"- "` bullet parsing strictly to natural-language prose lines.
- **4B · Prevent wrapped monospace words and prose-with-`=` from splitting into fake `code` blocks (`9618-W25-QP-43-Q1 (b), (b)(iii)` & `9618-S21-QP-41-Q1 (d)(ii)`)**:
  - Tighten `isMathematicalLayoutLine` ([questionSlicer.js](../src/ingestion/questionSlicer.js#L1050-L1056)) so prose continuations containing `=` (such as `has Code = "-" and Value = 0`) remain inside their enclosing list/paragraph.
  - When a wrapped line at normal wrap spacing continues an incomplete prose sentence/bullet and happens to contain only `Courier` tokens (`TheBoard`, `addNode().`), keep it attached as inline `code: true` runs inside the enclosing paragraph/list rather than splitting a standalone `<pre>` block.
- **4C · Fix `coveredSpans` dedup for `type: "code"` & capture adjacent array grids (`9618-S21-QP-41-Q1` page 2)**:
  - Fix [candidateRenderingFlow.js](../src/ingestion/candidateRenderingFlow.js#L200-L215) so when `block.type === "code"` overlaps `coveredSpans` (`trace.length < allTrace.length`), `componentForBlock` filters out covered grid lines/tokens instead of returning unfiltered `block.lines` / `block.text` verbatim (eliminating the duplicate `0 1 1 / emptyList 5 1 5 4 / 2 6 7...` code block under the linked-list grid).
  - Capture adjacent column headers (`Index`, `data`, `nextNode`) above the ruled grid as proper `<th>` headers so row 0 data (`1 | 1`) is not marked as table headers, align the unbordered `Index` column (`0..9`) or keep unified array representation, and preserve vector-boxed scalar displays (`startPointer [ 0 ]`, `emptyList [ 5 ]`, `HeadPointer [ 6 ]`) cleanly.
- **4D · Distinguish intra-cell prose wrapping from paragraph/entry breaks (`9618-W24-QP-41-Q2` `Horse`, `9618-W25-QP-43-Q1` `Board`)**:
  - Update `sortedCellRows` / `cellDisplay` in [sourceLayoutRegions.js](../src/ingestion/sourceLayoutRegions.js#L234-L272) so tight natural-language wraps (`~13 pt` baseline delta, e.g., `...the horse can\njump`) join cleanly with `" "` for responsive wrapping, whereas blank-line gaps (`~26 pt`) and code/attribute declaration lines (`Name : STRING`) retain breaks/paragraph spacing.
- **4E · Preserve double-spaced instruction line breaks & `indentLevel` / centering on `text` blocks (`0478-W25-QP-22-Q5 (a)`, `0478-W19-QP-11-Q7 (c)`, `9618-W22-QP-32-Q11`)**:
  - Prevent `continuationThreshold` in [questionSlicer.js](../src/ingestion/questionSlicer.js#L1088) from merging double-spaced separate lines (`CodeStore[]` -> `Complete the trace table...` at `26 pt` baseline / `15 pt` whitespace gap) across vertical whitespace gaps.
  - Propagate horizontal indentation/centering (`indentLevel` / `xMin` / centered `or` / boxed scalar alignment) onto `type: "text"` components in `candidateRenderingFlow.js` and render them visibly in the review UI.

### 5. Frontend CSS & layout improvements in R4 offline review UI (logged for Phase 3 UI consistency)

Per [human-gate1-r3-followup-backlog.md](../data/human-gate1-r3-followup-backlog.md), update preview CSS in [build-human-gate1-r2.js](../scripts/build-human-gate1-r2.js) so R4 inspection matches Phase 3 targets cleanly (no impact on JSON contracts):

- **Table sizing & cell alignment**: Constrain narrow tables (e.g., `Risk / Modifier` at `255.2 pt`) using `sourceBbox` ratio instead of global `width: 100%`, derive `<colgroup>` column proportions from `cell.bbox`, and restore centered cells where PDF evidence is centered (`9618-S21-QP-11-Q1`, `9618-W24-QP-41-Q2`).
- **Code typography**: Apply `"Courier New", "Courier Prime", Courier, monospace` across `code`, `pre`, and `.code-grid` instead of `ui-monospace`.
- **Figure sizing**: Size `.candidate-figure img` proportionally to `sourceBbox` (`min(100%, var(--pdf-width-px))`) so compact diagrams like `0478-W19-QP-11-Q7` (`172.7 pt`) stay crisp and unstretched.

## Verification and acceptance gates

1. Add targeted unit regressions covering all five workstreams (`readingOrder` multi-line top line, `AllAndNone` bold weight, `Working space` without preceding `[marks]`, hyphen matrix & wrapped monospace continuation, `coveredSpans` dedup on partial `code` blocks, `cellDisplay` intra-cell prose unwrap, double-spaced prose break).
2. Run `npm test`, `npm run validate:docs -- --mode full`, full 216-paper `validate:paper-corpus` into `data/phase1-gate1-r4-final.json`, human anchor verification into `data/phase1-gate1-r4-human-anchor-check.json`, and corpus audit before/after metrics into `data/gate1-r4-corpus-audit-after.json`.
3. Rebuild `output/candidate-v2-r4/gate1-r4-review.html` and `data/human-gate1-r4-spotcheck-packet.md` preserving all R3 cases plus any newly discovered corpus audit edge cases for **Human Gate #1 R4** sign-off.
