# PaperLens / CAIE CS Past Paper Streamlined Execution Plan

Status: `DRAFT`

Owner: Amelia Cai

Created at: `2026-12-01T04:50:00Z`

Authoritative scope: Consolidated streamlined execution roadmap for PaperLens
(`0478` IGCSE and `9618` AS/A Level, excluding `9709`) following Phase 0
repository unification.

Related documents:

- [Project README](../README.md)
- [Documentation Index](DOCUMENTATION_INDEX.md)
- [Authoritative Document Map](AUTHORITATIVE_DOCUMENT_MAP.md)

## Guiding Principles

- **Real-path verification over metadata ceremony:** verify changes directly
  against `src/ingestion/`, `src/retrieval/`, `src/server/`, automated tests,
  and full-corpus runs instead of multi-round manual manifest/hash packages.
- **Generic root-cause fixes only:** never introduce question-specific workarounds.
- **Strict frontend boundary:** `public/` never parses PDFs directly; it consumes
  built canonical indexes and backend APIs.
- **Four irreversible human gates only:**
  1. **Human Gate 1:** Freeze full-corpus canonical `0478` + `9618` data after
     spot-checking rendered questions.
  2. **Human Gate 2:** Approve production RAG vector indexing after auditing
     60-query retrieval and AI explanation citations.
  3. **Human Gate 3:** Approve production PostgreSQL `DATABASE_URL` and execute
     `npm run db:deploy`.
  4. **Human Gate 4:** Approve WeChat Pay / Alipay checkout rollout and public
     MVP launch.

## Phase 0 — Repository Consolidation (Completed)

- Preserve pre-consolidation local work on backup branch
  `backup/local-working-tree-2026-11-30` and local large runtime snapshots in
  `.local-archive/` (gitignored).
- Branch `dev/unified-mainline` from `origin/main` (retaining PR-06E production
  index baseline, PR #17 collaboration docs, and PR #18 Vercel public-site
  resilience).
- Integrate DB-C1/C2 hardening (`src/server/`), RAG offline retrieval
  (`src/retrieval/`, `contracts/retrieval/`), `src/ingestion/`,
  `tools/pdf_inspector/`, and the `0478` + `9618` past-paper PDF corpus.

## Phase 1 — Semantic Ingestion Closure

1. Freeze one concise global semantic policy separating natural-language literal
   repetition, code identifier reuse, and structural pattern repetition.
2. Complete human root-cause verification for the 5 native failure signatures
   using `HR-01`..`HR-08` and unaffected controls `HC-01`/`HC-02`.
3. Implement generic fixes across four waves and validate each wave directly
   against the full `0478` + `9618` PDF corpus:
   - **Wave 1 (`formalSemanticIr.js`, `semanticBlockDetection.js`):** 1-to-1
     source-owner binding and collision rejection.
   - **Wave 2 (`sourceLayoutSemanticLinearization.js`, `formalSemanticIr.js`):**
     pseudocode lexical/AST separation and structured `TABLE`/`LIST` nodes.
   - **Wave 3 (`pdfGeometry.js`, `parentChildOwnershipRepair.js`,
     `canonicalBoundaryValidatorAdapter.js`):** response-area geometry and
     parent/child derivation.
   - **Wave 4 (`canonicalBoundaryValidatorAdapter.js`, `src/retrieval/`):**
     validator applicability and structure-preserving retrieval projection.
4. Run full-corpus revalidation, rebuild `generated/production-question-index.json`
   and `public/assets/question-index.json`, and pass **Human Gate 1**.

## Phase 2 — Mark Scheme Alignment and RAG v1

1. Close remaining QP-to-MS pairing and missing Mark Scheme text gaps across
   `0478` and `9618`.
2. Regenerate the Retrieval Dataset from the frozen canonical corpus (text,
   `TABLE`, `LIST`, `PSEUDOCODE`, metadata, and citations).
3. Complete 60-query hybrid retrieval (`BM25` + vector + fusion) evaluation and
   connect grounded explanation / grading in `server.js`, then pass **Human Gate 2**.

## Phase 3 — Full-Stack Product Integration and Production DB

1. Complete `9618` A2 (`Paper 3` and `Paper 4`) checklists and Question Viewer
   coverage in `public/index.html` and `public/app.js`, and finalize MVP UI.
2. Provision production PostgreSQL (`prisma/schema.prisma`), verify DB-C2
   retention boundaries, and pass **Human Gate 3** to run `npm run db:deploy`.
3. Configure `DATABASE_URL`, `SESSION_SECRET`, `OPENAI_API_KEY`, and
   `PUBLIC_BASE_URL`, then verify `/api/health`, auth sessions, quota gating, and
   AI grading end to end.
4. Apply the official withdrawal policy to `0478-S23-QP-22-Q5`. Keep the
   database record and official notice with assessment status
   `WITHDRAWN_BY_SCHEME`. Block AI grading and explanation generation. In the
   Question Viewer show “官方已撤题/不计分”. Exclude withdrawn questions from
   practice sets and similar-question recommendations by default.

## Phase 4 — Closed Beta, Domestic Production, and Commercial Launch

1. Run a 2–4 week Closed Beta with target students to catch rendering, Mark
   Scheme, and AI explanation edge cases.
2. Complete domestic cloud hosting, domain/ICP compliance, legal terms/privacy
   retention alignment, monitoring, and rolling backups.
3. Integrate **WeChat Pay and Alipay** (extending `Purchase` provider mapping
   and signed async webhook verification; payment remains disabled through
   Phases 0–3), verify live payment/refund flows, and pass **Human Gate 4** for
   Public MVP Launch.

## Explicitly Deferred (Post-MVP)

- Additional syllabuses beyond `0478` and `9618` (such as `9709`)
- Multimodal diagram/image embedding reasoning
- Agentic RAG, long-term personalized memory, and Teacher Dashboard
