# PaperLens Phase 2 implementation plan

Status: `APPROVED`

Approval: `APPROVED_BY_HUMAN_REVIEW`

Reviewer: `Amelia Cai`

Reviewed at: `2026-12-04T00:39:45Z`

Owner: Repository maintainers

Created at: `2026-12-02T07:48:00Z`

Authoritative scope: Phase 2 Mark Scheme reconciliation and offline retrieval
evaluation for the approved R5 corpus of 0478 and 9618 question papers.

Related documents:

- [Phase 1 semantic review and owner approval](PAPERLENS_PHASE1_SEMANTIC_REVIEW.md)
- [Frozen Phase 1 source manifest](../data/phase1-r5-golden-baseline.json)
- [R6 human review results](../data/human-gate2-r6-review-results.json)
- [Frozen Phase 2 golden baseline](../data/phase2-v1-r6-golden-baseline.json)
- [Streamlined execution plan](STREAMLINED_EXECUTION_PLAN.md)
- [Retrieval Record v1](../contracts/retrieval/retrieval-record-v1.schema.json)

## Execution result

Human review is `HUMAN_REVIEW_PASS`, and Human Gate #2 is `APPROVED`. The frozen
R6 offline candidate reconciles all 216 schemes, 1,690 questions, and 5,180
assessment scopes (5,179 assessable scopes plus one official printed withdrawal
`0478-S23-QP-22-Q5`), resolves all 14 legacy unmatched entries, and conserves
all 1,616,906 source characters with 0 duplicate characters. In the 60-query
offline evaluation (`output/phase2-v1-r6/`), hybrid retrieval achieves Recall@10
`0.758`, MRR@10 `0.954`, and nDCG@10 `0.708` with 0 filter violations, 60/60
explanation references verified, and 56/60 grading references verified alongside
4 visual-mark-scheme abstentions. The R6 offline audit passed 74/74 checks
(33 private glyph/layout items and 41 scoring excerpts, including `RAGQ-032`
pseudocode continuity, `RAGQ-016` underline/inline-code/natural wrapping, and
`RAGQ-048` visual mark scheme policy) and received owner approval on
`2026-12-03`, authorizing production RAG vector indexing (`productionVectorIndexAuthorized: true`)
while leaving the legacy production indexes frozen until Phase 3.
[Human Gate #2 R6 review](../output/phase2-v1-r6/human-gate2-review.md)
· [R6 human review results](../data/human-gate2-r6-review-results.json)
· [Frozen Phase 2 golden baseline](../data/phase2-v1-r6-golden-baseline.json)
· [Historical R3 review](../output/phase2-v1-r3/human-gate2-review.md)
· [Historical R2 review](../output/phase2-v1-r2/human-gate2-review.md)

## Mark Scheme reconciliation

1. Rehash the approved R5 question index, its technical and human evidence, and
   each paired Mark Scheme PDF. Keep the QP IDs, parts, printed marks, parsed
   text, layout and Formal IR hashes fixed.
2. Re-extract all 216 Mark Schemes using native question, answer and marks
   cells. Preserve printed row order, answer groups, indentation, nested tables
   and word boundaries. Record source pages, cell geometry and span identities.
   Track gaps between independently discovered source spans and projections.
3. Map each positive-mark question or leaf against the printed hierarchy in
   its paired scheme. Cross-hierarchy labels and competing same-page rows
   require a row in the [official misnumbering register](../data/phase2-official-ms-typo-exceptions.json).
   Match the canonical question ID, scheme PDF SHA-256, native entry ID,
   and the literal printed reference and marks. An unresolved candidate
   reports `AMBIGUOUS`. Keep the source label and human review status on
   every exception. Both 0478-W25 23 Q8 rows and the prior misnumbering
   exceptions are confirmed and approved in the Human Gate #2 ledgers.
   Distinguish rubrics, repeated continuation rows and non-gradable material.
   Preserve examiner notices and official full-credit directions.
4. Audit all 1,690 top-level questions and 5,180 assessed scopes, including the
   two top-level misses and fourteen unmatched entries in R5. Report every
   unresolved, ambiguous and non-question disposition and the extraction coverage.
   Preserve the original R5 candidate as the input to a separate MS overlay.

## Retrieval v1 and human review

1. Validate each derived retrieval record against the v1 schema. Preserve
   canonical question words and semantic blocks plus paired MS text and citations.
   Keep PDF SHA, physical page numbers, relevant source spans and top-level/leaf
   scope in the provenance. Derive text for ranking without replacing structured
   content. Require unique question IDs and one record for each approved question.
2. Freeze a 60-query benchmark before the first score. Cover ten queries per
   syllabus-and-paper category and bind relevance judgments to PDF and question
   identity. Prior human judgments can be reused where both identities agree.
   Mark newly proposed judgments for human review. Preserve the exact pre-review
   benchmark in the offline packet. A reviewed question keeps its individual
   scoped judgments and uses the highest reviewed grade for question-level
   evaluation. Keep the source PDF, physical pages and excerpt for each scoped
   judgment.
3. Compare BM25, local sparse-vector cosine and hybrid retrieval. Publish per-query
   results, known-relevance recall and rank metrics, filter violations, zero-hit
   queries and runtime. Keep local vector results distinct from provider embeddings.
   Exercise answer/explanation evidence resolution with a local provider double
   and verify citations, official marks and missing-evidence abstention.
4. Assemble the Human Gate #2 evidence, including any unresolved mapping,
   provenance or evaluation deficiencies. Human approval governs publishing and
   production vector indexing (approved at Human Gate #2 on `2026-12-03`). The
   legacy production indexes and frontend remain on their existing contract
   during Phase 2.

## Local replay

From the checkout that contains the approved R5 candidate and both offline
review packets, run these commands in a new Phase 2 directory. Output writers
use exclusive creation. The audit uses the saved R5 store to replay its legacy
discrepancies. The comparison binds the exact original benchmark and datasets
and verifies the same ranked results for all 60 queries. It accepts a different
dataset digest only after verifying the official misnumbering metadata changes.
The visual PDF can carry forward when all four visual comparisons match R2.

```sh
phase2_replay_dir=output/phase2-v1-replay
mkdir "$phase2_replay_dir"
cp output/phase2-v1-r2/retrieval-benchmark-before.json \
  "$phase2_replay_dir/retrieval-benchmark-before.json"
python3 tools/pdf_inspector/extract_mark_scheme.py \
  --manifest data/phase1-gate1-r5-final.json \
  --root public/textbook_syllabus/pastpaper \
  --output "$phase2_replay_dir/mark-scheme-native-r5.jsonl"
python3 tools/pdf_inspector/verify_mark_scheme.py \
  --manifest data/phase1-gate1-r5-final.json \
  --root public/textbook_syllabus/pastpaper \
  --source "$phase2_replay_dir/mark-scheme-native-r5.jsonl" \
  --output "$phase2_replay_dir/ms-character-conservation-r5.json"
node scripts/audit-phase2-mark-scheme.js --output-dir "$phase2_replay_dir" \
  --source "$phase2_replay_dir/mark-scheme-native-r5.jsonl"
node scripts/build-phase2-retrieval.js --output-dir "$phase2_replay_dir"
node scripts/evaluate-phase2-retrieval.js \
  --dataset "$phase2_replay_dir/retrieval-records.jsonl" \
  --output "$phase2_replay_dir/retrieval-evaluation.json" \
  --baseline-evaluation output/phase2-v1/retrieval-evaluation.json \
  --baseline-dataset output/phase2-v1-r2/retrieval-records.jsonl \
  --baseline-benchmark "$phase2_replay_dir/retrieval-benchmark-before.json" \
  --comparison "$phase2_replay_dir/retrieval-comparison.json"
node scripts/verify-phase2-grounding.js --output-dir "$phase2_replay_dir" \
  --baseline-dir output/phase2-v1
cp output/phase2-v1-r2/short-excerpt-visual-evidence.pdf \
  "$phase2_replay_dir/short-excerpt-visual-evidence.pdf"
node scripts/build-phase2-review-packet.js --output-dir "$phase2_replay_dir" \
  --prior-dir output/phase2-v1 --comparison "$phase2_replay_dir/retrieval-comparison.json"
npm run test:phase2
```
