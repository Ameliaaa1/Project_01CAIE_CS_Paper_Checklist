# PaperLens Phase 1 semantic review

Status: `VALIDATED`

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
