# PaperLens Phase 1 R5 final closing plan

Status: `APPROVED`

Owner: Repository maintainers

Created at: `2026-12-02T06:50:00Z`

Authoritative scope: Final Phase 1 R5 convergence fixes after Human Gate #1 R4 review (resolving the 2 remaining FAIL questions, 2 PASS grouping notes, and 2 visual layout refinements).

Related documents:

- [PaperLens Phase 1 R4 remediation plan](PHASE1_R4_REMEDIATION_PLAN.md)
- [PaperLens Phase 1 semantic review](PAPERLENS_PHASE1_SEMANTIC_REVIEW.md)
- [R4 human review results](../data/human-gate1-r4-review-results.md)
- [R3 followup backlog](../data/human-gate1-r3-followup-backlog.md)

## Disposition

All six workstreams were verified. Human Gate #1 was approved after 37/37 spot checks passed. See the [frozen baseline](../data/phase1-r5-golden-baseline.json).

## Scope and guardrails

1. Build on the current Phase 1 working state on `codex/paperlens-phase1` (`532a6926` + R4 work) and inspect the archived R4 export in [human-gate1-r4-review-results.md](../data/human-gate1-r4-review-results.md) / `data/human-gate1-r4-local-review.json`.
2. Keep **Human Gate #1** active; do **not** start Phase 2 or modify `generated/production-question-index.json` or `public/assets/question-index.json`.
3. Emit clean R5 candidate outputs under `output/candidate-v2-r5/` (and `data/phase1-gate1-r5-final.json`, `data/phase1-gate1-r5-human-anchor-check.json`, `data/gate1-r5-corpus-audit-after.json`, `data/human-gate1-r5-spotcheck-packet.md`, `data/human-gate1-r5-checklist.md`) with zero regression across the 31 R4-passing questions (`#12` and `#13` retained clean for final human confirmation).

## Closing workstreams (all 6 remaining items)

### 1. Recover monospace code runs inside `AllAndNone` 2025 PDFs and short non-period line breaks (`#26 0478-W25-QP-22-Q5`)

- **1A · Monospace detection for `AllAndNone` CID glyphs**:
  - **Verified evidence**: On `0478_w25_qp_22.pdf` pages 7–8, regular `AllAndNone` prose letters have varying widths (`t=3.06`, `l=2.44`, `r=3.66`, `s=5.5`, `o=6.12`), whereas inline/table identifiers like `CodeStore[]` use constant `6.60 pt` (`600`-em) Courier outlines packed inside the same `CIDFontType0` font.
  - **Required fix**: Extend isolated CFF outline classification in [extract_text_blocks.py](../tools/pdf_inspector/extract_text_blocks.py) and [pdfGeometry.js](../src/ingestion/pdfGeometry.js) to detect monospace `AllAndNone` glyph IDs (constant `600`-em advance + highest outline similarity to monospace reference faces `"cour"`/`"cobo"`/`"coit"`/`"cobi"` rather than `"helv"`/`"hebo"`). Propagate `monospace: true` across both prose spans and table cells (`SOURCE_GRID`), with strict precision (no proportional prose false-marked monospace).
- **1B · Preserve explicit instruction line break before independent capitalized sentence (`0478-W25-QP-22-Q5 (c)`)**:
  - **Verified evidence**: On `0478_w25_qp_22.pdf` page 8, `Write the pseudocode required to declare and initialise the array CodeStore[]` ends at `xMax = 482.2` (leaving ~`66 pt` free space before the right body rail `~548`) without a period, followed at single-line spacing (`y=284.9 -> 297.9`) by the standalone sentence `You do need to declare any variables used.`.
  - **Required fix**: In [questionSlicer.js](../src/ingestion/questionSlicer.js#L1183-L1193), stop merging two lines under `isContinuation` when the earlier line terminates comfortably short of the right line-wrap boundary (enough room remained for the next line's first word plus spacing, yet it wrapped early, ending on an identifier/bracket/symbol such as `CodeStore[]` before a new capitalized standalone sentence). Audit across the full corpus to avoid breaking genuine mid-sentence wraps.

### 2. Support left-side borderless QBE row headers and blank QBE answer grids (`#34 0478-S19-QP-21-Q5`)

- **Verified evidence**: On `0478_s19_qp_21.pdf` page 13, both `(c)` (`GRID::13:grid:0`, `x=82.12..558.36, y=90.03..226.09`) and `(d)` (`90` vector border segments at `x=82.0..558.5, y=395.4..531.0`) have 6 left-aligned labels (`Field:`, `Table:`, `Sort:`, `Show:`, `Criteria:`, `or:`, `xMax ≈ 76.47`) printed outside the ruled left grid border aligned row-for-row with the 6 table rows. Currently `(d)` collapses to `table-response-1`, both `(c)` and `(d)` spill the 6 labels as standalone `<p>` / fake `.code-grid` (`Criteria:`), and the leftmost `x=37.96` label shifts `applyTextPosition`'s rail so `(d)` prose falsely indents `11.1%`.
- **Required fix**:
  - Recognize bordered QBE / blank multi-row editable tables (like `(d)`'s 6-row vector grid) as genuine editable `SOURCE_GRID` structures instead of dropping to `table-response-1` (checking all QBE questions corpus-wide).
  - Generalize borderless side-column attachment in [sourceLayoutRegions.js](../src/ingestion/sourceLayoutRegions.js) so row-aligned borderless labels sitting immediately left of a ruled grid (`xMax < grid.xMin`, one label per row band) fold into Column 0 (`borderless: true`) of that table and are consumed by `coveredSpans` (never emitted after the table, never classified as `code`, and never distorting `applyTextPosition` paragraph rails). Also ensure standalone `Criteria:` prose labels never match `line.code`.

### 3. Merge contiguous same-owner, same-style code blocks across adjacent PDF blocks (`#33 9618-S24-QP-21-Q5`)

- **Verified evidence**: In `9618_s24_qp_21.pdf` page 10, `PROCEDURE Process(Format: STRING) ... ENDPROCEDURE` spans 7 contiguous PDF native blocks (`10:5`..`10:11`) with uniform spacing (`pitch = 26 pt`) and zero intervening prose or answer fields. [mergePrintedCode](../src/ingestion/candidateRenderingFlow.js#L496-L518) keeps them split into 7 `.code-grid` boxes because `boundTogether` rejects adjacent components whose `rawBlock` / `originalCodeGroup` differ.
- **Required fix**: In [candidateRenderingFlow.js](../src/ingestion/candidateRenderingFlow.js#L480-L518), allow immediately adjacent `type: "code"` components with identical `page`, owner/scope (`leafId`, `scope`), uniform spacing (`regularCodePitch`), and `compatibleCodeRail` (with zero intervening non-code components or ellipses) to merge into one unified `.code-grid` block even when PyMuPDF placed consecutive indented lines in separate native blocks—while preserving explicit multi-snippet gaps, ellipsis breaks, and intervening responses verified in R3.

### 4. Keep paired side-scalar boxes grouped before their array table (`#32 9618-S21-QP-41-Q1`)

- **Verified evidence**: In `9618_s21_qp_41.pdf` page 2, `startPointer [0]` sits at the top-left of `Index | data | nextNode` and `emptyList [5]` sits beside row 2. Linear `yMin` ordering splits `startPointer [0]` above the table and pushes `emptyList [5]` below it.
- **Required fix**: In [candidateRenderingFlow.js](../src/ingestion/candidateRenderingFlow.js), detect multiple `boxedValue` scalar components flanking the same `table` on its side within the same `page`, `leafId`, and `scope` (with no intervening prose/headings between them and the table) and group/render them cleanly together directly preceding their table (flex row/chip group in preview UI).

### 5. Fix `cellAlignment` so multi-line or flush-left table cells are never falsely centered (`#19 Horse`, `#18 Board`)

- **Verified evidence**: [cellAlignment](../src/ingestion/sourceLayoutRegions.js#L279-L288) checks `Math.abs(left - right) <= 4` on the merged outer box `cellLineBox(items)`. Any multi-line cell or full-width declaration touching standard left (`~5.7 pt`) and right (`~5.7 pt`) margins falsely gets `textAlign: "center"` (observed in `9618-W24-QP-41-Q2` `Horse` rows `(1,0)`, `(1,1)`, `(2,1)` and `9618-W25-QP-43-Q1` `Board` rows `(1,0)`, `(2,1)`).
- **Required fix**: Require `textAlign: "center"` ONLY when **every physical row** in the cell is individually centered relative to `frame` and not merely a flush-left full-width line/prose block sharing a left margin rail near `frame.xMin`. Preserve legitimate centering on short headers/values (`Horse`, `Board`, `Risk`, `Modifier`, `0.6`, `Pixel`, `File header`, `Index`, etc.).

### 6. Remove inline `<code>` background highlight color (`build-human-gate1-r2.js`)

- **Verified evidence**: [build-human-gate1-r2.js](../scripts/build-human-gate1-r2.js#L155) applies `code{background:#eaf0f4;padding:0 .12em}`. With `"Courier New", "Courier Prime", Courier, monospace` active, this background creates distracting patchy boxes inside prose and grey crossed-out table cells (`9618-W22-QP-32-Q11`).
- **Required fix**: Remove `code{background:#eaf0f4;padding:0 .12em}` completely so inline `<code>` keeps a transparent background (`Courier New` font alone provides clean distinction), matching the updated [backlog](../data/human-gate1-r3-followup-backlog.md).

## Verification and final Gate #1 closing criteria

1. Add unit tests covering `AllAndNone` monospace CID detection, short non-period instruction break (`CodeStore[]`), side-labelled & blank QBE grids, contiguous cross-block procedure merging, paired scalar boxes before an array table, and per-row `cellAlignment` (excluding multi-line prose/declarations).
2. Run `npm test`, `npm run validate:docs -- --mode full`, full 216-paper `validate:paper-corpus` (`data/phase1-gate1-r5-final.json`), 10-anchor check (`data/phase1-gate1-r5-human-anchor-check.json`), and corpus audit (`data/gate1-r5-corpus-audit-after.json`).
3. Rebuild `output/candidate-v2-r5/gate1-r5-review.html` and `data/human-gate1-r5-spotcheck-packet.md` (preserving all 35 questions cleanly plus any new audit cases, noting `#12`/`#13` for confirmation alongside `#26`, `#32`, `#33`, `#34`, `#19`, `#07`), update [PAPERLENS_PHASE1_SEMANTIC_REVIEW.md](PAPERLENS_PHASE1_SEMANTIC_REVIEW.md) if appropriate, and stop cleanly at **Human Gate #1 R5** before any Phase 2 work.
