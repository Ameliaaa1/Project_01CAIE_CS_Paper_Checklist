# PaperLens Phase 1 semantic review

Status: `APPROVED`

Owner: Repository maintainers

Created at: `2026-12-01T05:00:00Z`

Authoritative scope: Phase 1 source vocabulary, corpus selection and historical mechanism dispositions for the 0478 and 9618 question-paper validation run.

Related documents:

- [Streamlined execution plan](STREAMLINED_EXECUTION_PLAN.md)
- [Contributor onboarding](ONBOARDING.md)

## Global vocabulary

- **Literal content repetition** records the same meaningful visible natural-language name, word, phrase or instruction within the reviewed question. Normalize whitespace and layout only. Examples include Darius and lossless compression. Exclude standalone function words, page furniture, marks and routine exam boilerplate.
- **Identifier reuse** records the same explicit code or pseudocode identifier, such as `Counter`, across source positions. Keep the positions and intact spelling.
- **Structural pattern repetition** records recurring physical structure, such as answer rows, table rows or list-item layouts. Record the regions and their roles independently of literal repeats.

## Corpus and validation

Use `npm run validate:paper-corpus -- --inventory-only` to inspect the source inventory. Use `npm run validate:paper-corpus -- --output data/phase1-qp-run.json` for the all-QP comparison. The directory under `data/` is local and the script refuses to replace an existing report. A blocked paper produces a nonzero exit with the complete report retained.

The canonical scan selects QP, MS and PM from the two subject directories, verifies duplicate copies by SHA-256 and blocks conflicting bytes or in-scope files without a canonical copy. Auxiliary 9618 inserts stay linked to the corpus. The validation run processes QPs and records the geometry, slicing, IR and two source-validation layers. A result can still carry a local review blocker after the IR validators pass. Compare paper totals and question-level findings on identical input identities across revisions. Canonical index publication and QP/MS alignment have separate gates.

## Ten bound samples

The existing human-reviewed cases were resolved against the new directory by PDF SHA-256. Original question boundary anchors were checked on the original physical pages. Historical observations describe their respective execution baseline. A repair in a prior workspace still needs a real run on this branch.

| Case | Observed mechanism and review disposition |
| --- | --- |
| HR-01 | Cross-page printed marks were claimed by two subparts. Preserve the unique printed owner and keep the table and answer allocations distinct. |
| HR-02 | A classification table's instruction or list projection acquired code ownership. Separate the printed examples from the right-hand tick choices. Compare intro evidence independently of the ownership collision. |
| HR-03 | Algorithm examples and writable table cells have different owners. A separate intro on the observed AST lacks source bindings. Verify both mechanisms before linking the two diagnoses. |
| HR-04 | The array-subscript answer slot sits between printed code fragments. Preserve the slot, the two whole-line spaces and the printed terminator. Lexical, ownership and mark attribution evidence must remain independently identifiable. |
| HR-05 | Printed declarations belong to the code, with the source instruction before them. The later standalone Big O prompt exposes a separate context-applicability false positive. |
| HR-06 | Printed quotes enclose the first WRITEFILE answer slot. The ELSE line has an unquoted slot. Both are writable fields, with printed literal text conserved separately. |
| HR-07 | The first FOR line crosses a source fragment boundary. A later comma has independent source evidence. Retain the printed syntax and the exact occupied answer spans. |
| HR-08 | Four printed declarations leaked into the intro. The fifth declaration begins the writable area. The conflicting validated status is attached to the same AST as the intro failure. |
| HC-01 | Existing unaffected ownership control. Keep the RAM question's source boundaries and compare stable diagnostics. |
| HC-02 | Existing unaffected ownership control. Match by PDF identity and original anchors when historical aliases differ. Keep the Anya question's source boundaries intact. |

`DUPLICATE_SOURCE_SPAN_OWNER` reports a real invariant breach with several producer mechanisms. `AST_INTRO_SOURCE_EVIDENCE_MISSING` is an empty-binding subtype of the observed intro mismatch. A populated but unsupported intro needs its own source-boundary investigation. `PSEUDOCODE_LEXICAL_SEMANTICS` covers source-token and writable-region disagreements. `FALSE_SOURCE_BOUND_VALIDATED_SEMANTIC` is a downstream status contradiction on a node with another failure. Each mechanism needs a source-backed regression. Scope changes to validators require a verified case of incorrect applicability.

## First measured comparison

Both runs selected the same 216 QPs by PDF SHA-256 and sliced 1,690 questions.
The Phase 0 baseline had 0 passing papers under this composite gate. The first
Wave 1 change removed fabricated text-span IDs for geometry-only areas and kept
explicit shared-context spans with their canonical owner. It produced 57 passing
papers, with 159 still blocked and no new question-level diagnostic code in the
same-population comparison. Papers with duplicate span ownership dropped from
139 to 67. The geometry-only response areas remain present and unverified where
their underlying source does not support a text-span claim.

The restored source-layout test from the backup branch passes on the real 9618
June 2022 Paper 23 Q9 PDF, including the `Generate()` reading order. Keep it in
the routine test command. This control alone does not close Wave 2.

Use `--compare data/phase1-qp-baseline-b39b6199-named.json` with a new output path
to calculate the paper transitions and question-level diagnostic differences.
The original report and first Wave 1 output live under the local ignored
`data/` directory. The 57/216 result is progress on the composite run and does
not permit Canonical Corpus v2 approval.

The next Wave 1 change redistributes competing printed mark claims only when
native source anchors prove one matching allocation in every leaf interval.
0478 March 2019 Paper 12 Q4 gives the table in part (b) its printed [5] on
physical page 5 and part (c) its printed [4] on physical page 6. The copied
negative leaves the conflict visible when the original mark glyph evidence is
unverified. The same 216-paper run now has 60 passing papers and 156 blocked,
50 papers with duplicate source owners, and no introduced question diagnostic.

A remaining owning-span collision was traced to the slicer on 0478 June 2020
Paper 23 Q4. The genuine part (a) marker begins its physical row. In the phrase
“part (a)” on a later row, the reference was also accepted as a marker, which
created a second leaf with the same identity. Fix the distinction at the source
boundary and preserve both pieces of printed content.

The separate historical-entrypoint benchmark returned artifacts for 2 of 216
papers and blocked on native mark authority for 202. Keep that snapshot out of
the integrated branch until the incompatible runtime behavior is resolved.

## Follow-up source checks

- The explicit search-complexity prompt now stays self-contained on both June
  2024 Paper 31 and 33. The source-backed negative with a genuinely missing
  earlier algorithm still reports missing context.
- Printed search declarations stay in code ahead of the original first answer
  slot. June 2022 Paper 32 Q8 and June 2024 Paper 31 Q10 pass source-evidence
  validation. A first draft also touched two routine headers and introduced
  intro diagnostics. The narrowed version preserves those routines and cleared
  the introduction diagnosis on four papers in the same 216-paper run.
- A trace-table instruction remains a table response even when the printed
  prompt mentions an algorithm. The real 0478 November 2024 Paper 21 Q9(c)
  keeps its table and answer area, with no invented code editor. The comparison
  reduces duplicate-owner papers from 46 to 42 and intro mismatch papers from
  33 to 18, with 60 papers still passing.
- Read-only context sampling on ten affected papers found both self-contained
  prompts and genuine references to earlier tasks. Avoid using a global removal
  of the context check as a corpus fix.
- The standalone `Task` labels in pre-release material no longer start exam
  questions. On 0478 June 2019 Paper 21, the real Q1 starts on physical page 3
  and Q2 on page 8. Q1's five leaves sum to its printed 20 marks. The same
  corpus comparison clears the only mark-sum mismatch. The newly recovered
  Q1 and Q2 text exposes missing-context diagnostics on this same paper.
  Q1 explicitly refers to pre-release tasks and needs source-backed linkage.
  Q2's context diagnostic requires a separate applicability check.

## Wave 3 checkpoint

The cleaned inventory contains 216 readable QPs. Comparing the same PDF hashes
and 1,690 question IDs with `data/phase1-step0-baseline.json` produced 64 passing
papers and 152 blocked in `data/phase1-wave3-checkpoint-r1.json`. No paper became
blocked and no question ID or question-level diagnostic was added or removed
except for cleared diagnostics. Duplicate span ownership fell from 42 papers
to 13. Multiple ownership of the same source element fell from 3 papers to 0.

| Source correction | Passing | Blocked | Papers with duplicate span ownership |
| --- | ---: | ---: | ---: |
| Clean baseline | 60 | 156 | 42 |
| Structural labels, references and nested context | 61 | 155 | 39 |
| Answer field labels and printed choice boundaries | 62 | 154 | 32 |
| Final-question mark intervals and printed code lines | 63 | 153 | 17 |
| Right-margin marks and flowchart response boundaries | 64 | 152 | 14 |
| Page headers, dotted rows and independently recovered leaf marks | 64 | 152 | 13 |

The HR-01 mark split remains intact. HC-01 and HC-02 retain their question and
leaf boundaries; the mark intervals recover the printed [3] for HC-01 (e) and
[2] for HC-02 (a)(i). The same source check recovers HR-02 (a) and (b), each [4].
HR-03 now excludes the machine-font page header. Its five printed allocations
are [2], [2], [3], [4] and [3] on physical pages 12, 12, 12, 13 and 14.
HR-04 retains its observed slots and printed lines with one fewer duplicate
owner. Its remaining split assignment and its lexical findings still need
source-backed reconstruction. The branch-level comparison records existing
findings on these questions.

Residual ownership collisions are confined to projections of printed code,
including native drawing fragments, a two-column expression table, and a
bullet-list preamble that was interpreted as code. The W22 Paper 32 Q11(b)
original has five writable rows printed as wide ellipsis runs.
The rows now retain native spans and produce five writable slots; the list
and split assignments still need separate source roles. See the local
`data/phase1-wave3-remaining-owner-conflicts-r3.json` and
`data/phase1-wave3-layout-observations-r2.json` for the candidate source spans
and native page geometry. Wave 3 remains open.

## Wave 3 closure

`data/phase1-wave3-final.json` compares the 216 source PDF identities and
1,690 question IDs against the checkpoint. The composite corpus gate reports
65 passing and 151 blocked papers, with zero introduced question diagnostics
or newly blocked papers. Both ownership diagnostics targeted by Wave 3
are zero across the corpus.

The list preamble keeps its native LIST and continuation spans and the five
editable rows keep their original source links. Code ownership now requires
a bound code role on the original row, including a native assignment contour
when the printed operator is vector art. The expression grid keeps printed
results with their original sources and emits only editable expressions in the
code-line projection. This wave establishes ownership while lexical and
reconstruction validation continue to report their own findings.

## Wave 4 closure

`data/phase1-wave4-pseudocode.json` records 69 of 216 passing papers on the
same PDF bytes and question IDs, with zero introduced findings or newly
blocked papers. The two AST introduction findings and the paired lexical
and source-bound status findings have each reached zero.

The renderer now preserves verified printed comma separators and divides
fixed tokens at a source-bound editable operand. A pair of quotes around a
slot remains two physical delimiters. Same-line slots keep distinct native
span IDs and response-area links. In two-column expression grids, the
printed result remains in its own cell even when the expression has several
writable operands. HR-04, HR-06 and HR-07 retain their original slot counts.

## Wave 5 closure

`data/phase1-wave5-context.json` reports 209 of 216 passing papers with zero
missing-context findings and zero regressions. The seven remaining papers
carry glyph findings. The per-leaf source review in
`data/phase1-wave5-context-binding-ledger.json` covers all 356 previous
context findings. Local prompt content suffices for 327. The printed
Section A notice and earlier task material bind 16. A prior leaf with
verified spans supplies context for 13. The cohort contains no verified
physical parent preamble that was dropped from its leaf records.

An unbound earlier-leaf reference or a missing pre-release notice still
blocks. Cross-leaf references retain the earlier source owner. A learner
algorithm is represented by the earlier task specification and its writable
area, with its original source link.

## Wave 6 closure

`data/phase1-final-216-pass.json` reports 216 of 216 papers and 1,690
questions, with zero blocking findings and zero regressions against Wave 5.
The seven outstanding glyph cases have native font evidence on their original
pages. Accented Latin terms and the printed null-pointer notation retain
their original Unicode in the canonical text. An ambiguous or missing font
mapping leaves the suspicious-glyph check active.

## Human Gate #1

The final inventory found 216 QPs with no source inventory blocks. The final
full run and reproducibility check contain the same question identities,
findings and 1,690 Formal IR hashes. All 28 automated test scripts passed.
Full documentation validation reported zero blocking findings.

Candidate v2 uses the matched source QPs and mark schemes. All 1,690 entries
passed the rendering contract and rendering quality checks, with zero
warnings and zero blocks. The existing mark-scheme extractor yielded
5,156 entries, of which 5,140 mapped to candidate questions or leaves.
Two questions carry the explicit `NO_MAPPING_PRESENT` status. The preview
retains the unmatched records without inventing a question association.

The gitignored bundle is under `output/candidate-v2/`. The 20-question
review packet at `data/human-gate1-spotcheck-packet.md` includes the
regression anchors, repairs across Waves 3–6 and the cross-modal Paper 3,
Paper 4 and 0478 samples. Its earlier-leaf context sample references an
original task specification, and a separate control preserves a printed
parent stem. The gate state is `AWAITING_HUMAN_GATE_1_REVIEW`.

## Human Gate #1 R2

The R1 human review recorded 11 failed, seven pending and two passing questions.
The R2 corpus validation used the same 216 source QPs and 1,690 question IDs,
with zero new diagnostics against the previous passing report. The corpus has
4,829 nested child records after restoring the two visibly separate (b)(ii)
parts on PDF pages 2 and 6 of 9618-S22-QP-23. The original candidate had 4,827
nested child records, and both question marks totals are conserved. Both include
351 standalone questions in addition to the nested records.

The audit evidence is in `data/gate1-r2-corpus-audit-before.json` and
`data/gate1-r2-corpus-audit-after.json`. The original Before ledger remains
byte-for-byte intact. The same-slot prefix detector was extended to match the
source row after reclassification. Its comparable Before count is 13 in
`data/gate1-r2-corpus-audit-before-code-slots-addendum.json`.

| Measured occurrences | Before | After |
| --- | ---: | ---: |
| Body tokens classified as repeated footers | 174 | 0 |
| Symbol-font values emitted as ASCII | 211 | 0 |
| Next-section headings in leaf text | 28 | 0 |
| Removed non-score bracket values | 5 | 0 |
| Native bracket values omitted from layout | 38 | 0 |
| Misassigned post-score introductions | 1 | 0 |
| Post-score navigation text candidates | 4 | 0 |
| List marker displacement flags | 717 | 2 |
| Physical code rows split across AST lines | 70 | 0 |
| Missing vector assignment arrows in AST | 68 | 0 |
| Missing printed prefixes on slot lines | 13 | 0 |
| Missing vector assignments in preview blocks | 496 | 0 |
| Ruled region without matching structured coverage | 824 | 0 |
| Response box over prompt or another leaf | 405 | 0 |
| Printed figure without a matching full crop | 301 | 0 |

The ruled-table and vector scans measure geometry-backed detections under the
documented rules. Where a detected vector component is the same source
rectangle as a rendered grid, or a detected ruled outline lies inside a
source-bound syntax diagram, the After ledger records the alternate
projection and its bounds. The table scan covers ruled grids. The figure scan covers native raster and
vector evidence under the recorded thresholds. Candidate entries with insufficient evidence for an exact
working-area position carry an unresolved physical-geometry state. The After
audit records 289
of those areas. Their physical coordinates remain unset pending evidence.
The two residual list marker flags reflect an earlier occurrence of the same
word in prose. The real list starts with the original bullet in the final
candidate (0478-S19-QP-13-Q1-D `• browser` and 9618-W22-QP-42-Q2-D
`• name`).

All 1,690 candidate entries passed the
rendering contract and 1,690 passed the rendering
quality check. The offline comparison in `output/candidate-v2/gate1-r2-review.html`
has the original 20 cases and seven newly sampled papers. Its source page
images, candidate figures and report all bind the same PDF and index identities.
The companion packet and blank checklist are under `data/`.

Human Gate #1 R2 is awaiting manual approval. The production and browser
indexes retain the SHA-256 identities recorded in the R1 candidate audit.


## Human Gate #1 R3

The R2 human review recorded two fully passing questions and 25 with a reported
difference. R3 reconciles PDF source geometry, typography, component order and
answer placement in the candidate rendering flow. The JSON and offline preview
use the same ordered components. The scorer metadata, grouped headings, table
ownership and response areas retain the PDF identities that support them.

The final corpus run covered the same 216 QPs and 1,690 question IDs as R2.
All 216 papers passed and the comparison introduced zero findings. Two final
runs produced identical report bytes. The ten original HR/HC anchors passed
their source, ownership, score and slot invariants. All 28 npm test scripts
and full documentation validation passed.

| Audit measure | Before | After |
| --- | ---: | ---: |
| Questions without a PDF-ordered rendering flow | 1,690 | 0 |
| Pre-release materials without structured layout | 28 | 0 |
| Layout blocks with native bold and no bold run | 4,397 | 0 |
| Layout blocks with native italics and no italic run | 7 | 0 |
| Layout blocks with native monospace and no inline code run | 3,965 | 34 |
| Mixed-font code candidates | 1,211 | 14 |
| Possible unattached list continuations | 63 | 0 |
| Page references with no target | 26 | 0 |
| Paper 4 leaves with submission instructions in the question text | 672 | 0 |
| Ordinary answer lines after native working-space headings | 131 | 0 |
| Drawing response regions shorter than 40 pt | 45 | 0 |
| Logic-gate prompts without a page figure | 1 | 0 |
| Questions containing adjacent raw code blocks | 151 | 118 |
| Numbered pseudocode ASTs with exclusively zero indent | 3 | 0 |

The 34 inline code-run signals are verified preformatted code blocks. Their
monospace rendering is provided by the block. The 14 mixed-font candidates
include 12 source-bound pseudocode blocks, one SQL display and one standalone
assignment example. The raw adjacency count includes separate code excerpts.
The 18-line and 32-line representative algorithms each retain exact source
order in one displayed block. Six reviewed pairs have distinct native text
blocks and a 26 pt source gap between their baselines. Printed ellipses and
intervening answer areas also preserve separate fragments. Compared with the
first R3 flow, the final flow reduced adjacent code-component pairs from 529
to 91. The narrower same-page, same-owner close-pair count fell from 262 to
11. The six native gaps and five ellipsis-adjacent pairs account for those
11 flags.

A visual fidelity difference remains recorded for `9618-S24-QP-21-Q5`,
physical PDF page 10. The three quoted X, Y and Z CASE labels and their
right-hand expressions are split in the candidate. The source-drawn
assignment arrows are absent for those rows. The other numeric and
OTHERWISE CASE regression uses separately verified arrow geometry.
This item requires source inspection before accepting R3 presentation fidelity.

The full final scan covers 3,276 PDF pages and 5,180 question leaves, including
standalone questions. All 45 originally short drawing canvases retain their
area identities and have source-proven drawing bounds. The figure audit
matched 111 existing crops byte for byte, 11 old wrappers to the same ruled
grid and surrounding text, and four old crops to enclosing drawing canvases.
Three additional compact gate figures and the reviewed residual diagrams or
array illustrations were restored. The seven grid-shaped projections removed
in the last pass were verified against their retained printed figure.
Six have all drawing IDs represented in the replacement figure. The seventh
retains the same figure bytes and the remaining drawing lies inside its crop
boundary. The final candidate contains 120 printed figures and 142 drawing
canvases. The offline packet embeds 99 individually verified PNG images.

The versioned candidate is under `output/candidate-v2-r3/`. It contains 1,690
rendering-contract passes and 1,690 rendering-quality passes, with zero
warnings or blocks. Both production index hashes match the R2 baseline. The
offline review includes the original 27 questions in order and five
out-of-sample questions. The review packet and blank checklist are in
`data/human-gate1-r3-spotcheck-packet.md` and
`data/human-gate1-r3-checklist.md`. The gate state is
`AWAITING_HUMAN_GATE_1_R3_REVIEW`.

## Phase 1 closure and Human Gate #1 approval

The owner approved **Human Gate #1** after all 37 R5 spot checks passed.
The original 35 questions retain their R4 order. Two QBE variants extend the
coverage. The R4 pending checks #12 and #13 and the two R4 failures #26 and
#34 passed in R5. The separate technical and human evidence is preserved below.
[R4 review](../data/human-gate1-r4-review-results.md) ·
[R5 review](../data/human-gate1-r5-review-results.md) ·
[Structured human result](../data/human-gate1-r5-review-results.json)

| Check | R4 | R5 |
| --- | ---: | ---: |
| QP validation | 216/216 | 216/216 |
| Question rendering contract and quality | 1690/1690 | 1690/1690 |
| HR/HC anchors | 10/10 | 10/10 |
| Human spot checks | 31 PASS, 2 FAIL, 2 PENDING | 37 PASS, 0 FAIL, 0 PENDING |

R5 retained the 31 R4 passing cases and both R4 pending controls. The full run
reported no added or removed questions and no new diagnostic. The corpus audit
covered 3,276 pages and 5,180 leaves. Native QBE evidence supports 40 grids,
including 26 recovered writable blank grids. The retained source figures and
table/answer structure passed the candidate integrity checks.
[Full QP validation](../data/phase1-gate1-r5-final.json) ·
[Source anchors](../data/phase1-gate1-r5-human-anchor-check.json) ·
[Corpus audit](../data/gate1-r5-corpus-audit-after.json)

### Frozen R5 candidate

The approved canonical input is the local, read-only candidate under
`output/candidate-v2-r5/`. The directory remains outside Git. The committed
manifest records the SHA-256 of every file and the corresponding review and
validation artifacts. Recompute the input digests before any derived build.
[Golden baseline manifest](../data/phase1-r5-golden-baseline.json)

| Artifact | SHA-256 |
| --- | --- |
| Candidate tree, 368 files | `3441f7242e7a00deb165694d45366d5787467c30fc6e17d8ecb98c6130046d32` |
| Candidate question store | `6acd2b4291004ff984d9fb93f913c2c2075f1a559c7105924796ab6c05c332a3` |
| Candidate question index | `f6ee7326d61b6dcdd54af79661f625dcff05e8d38e1acd15886f05350ee10115` |
| Rendering integrity | `8346e1d54b9229dcd4b579bbb5165da3381a78ebe518bc58fe916234a151700b` |
| Offline review HTML | `4c3e0670da4e22289b9ae3604f3a13d649e33d3fdcabd26feb6520c1b059d956` |

Human review is `HUMAN_REVIEW_PASS`, and Human Gate #1 is `APPROVED`.
The production and browser index bytes retain the earlier legacy contract
used by `public/app.js`. Phase 2 derives Mark Scheme links and retrieval data
from the approved R5 bytes. The R5 snapshot records 2 questions without an MS
mapping and 14 unmatched MS entries for Phase 2 reconciliation.
