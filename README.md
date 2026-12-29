# PaperLens

Status: `CURRENT`

Owner: Repository maintainers

Created at: `2026-06-10T03:31:34Z`

Authoritative scope: Product overview, local setup, controlled runtime assets, checks and release procedure.

Related documents: [Documentation Index](docs/DOCUMENTATION_INDEX.md) and [Documentation Standard](docs/DOCUMENTATION_STANDARD.md).

PaperLens helps Cambridge International Computer Science students revise against the **2026 syllabus**. It covers IGCSE **0478** (Papers 1–2) and AS & A Level **9618** (Papers 1–4).

- **Checklist & Notes** connects 74 sections (26 for 0478 and 48 for 9618) to syllabus objectives, worked examples and related questions.
- **Question Finder** searches 1,690 questions from 216 papers by topic, section or question reference. Narrow the course or query to refine the top ten results. **Archive** opens the original papers and mark schemes.
- **Practice** supports inline answers, code, tables and diagrams. Eligible objective answers get an instant local check. AI Coach grades only `BOUND` scopes and checks each quoted passage verbatim against its cited source. Check the official scheme when a score is disputed. Visual schemes require self-review and withdrawn questions receive no score.
- **My Revision** keeps scores and feedback in the current browser, separated by account. Drafts stay in the current tab. Use the same browser to resume.
- **Support** on the sign-in, sign-up and access-code screens records a contact email and category for manual follow-up. No automatic reset email is sent. Use **Report an issue** on a question or its feedback to review the selected subquestion, source pages, content version, category and description before sending. Never send passwords, full access codes or other credentials.

## Run

Use Node.js 24 (the test suite uses `Map.groupBy`), npm and Python 3.12. Run from the repository root in a clean development shell. Keep the virtual environment outside the checkout.

```sh
npm ci
python3 -m venv "$HOME/.venvs/paperlens"
. "$HOME/.venvs/paperlens/bin/activate"
python3 -m pip install -r tools/pdf_inspector/requirements.txt
```

For a disposable local session without database or AI credentials, run the following and open [localhost](http://127.0.0.1:3000/).

```sh
env -i PATH="$PATH" HOME="$HOME" DATA_DIR="$(mktemp -d)" HOST=127.0.0.1 PORT=3000 npm start
```

A Git-only checkout serves the UI and limited local search. Full practice and retrieval need the controlled assets below. Local file storage is for development only. Keep its directory private and outside the project.

`GET /api/health` checks liveness. `GET /api/ready` checks the RAG index, enabled overlays and a read-only database query. Expect **503** on a file-only setup, even with all bundles installed. A release needs **200** with `ragIndex`, `phaseB`, `special` and `database` all `ok`.

## Controlled assets

| Environment | Available files | Checks |
| --- | --- | --- |
| Git checkout and CI | Tracked code, public assets, source PDFs, reference manifests, index mirrors and test fixtures | Documentation and offline tests. No production credentials or private download. |
| Restored checkout | Git files plus 397 approved files in three ignored directories | Full corpus tests and strict deployment preflight |
| Production | Verified checkout with the same bundles, production settings and migrated PostgreSQL | Release approval, CLI deploy, readiness and smoke checks |

The release based on `7b47b3c8` binds `generated/production-rag-index/` (266 files), `generated/phase-b-overlay/` (4) and `generated/special-question-overlay/` (127). `scripts/controlled-assets.py` pins the three manifest SHA-256 digests, then checks each listed file's size and digest. The archive contains only these files. Eight other protected assets travel in Git.

**Create a private copy** on a verified machine with all three bundles. Set `ARCHIVE` to a new file in an existing, access-controlled directory outside the checkout. The deterministic ZIP is unencrypted. Keep it in restricted storage and retain its SHA-256 separately.

```sh
ARCHIVE="$HOME/private-backups/paperlens-7b47b3c8-v1.zip"
npm run assets:pack -- "$ARCHIVE"
```

**Restore** in a fresh checkout containing these scripts, after installing dependencies. Obtain the approved ZIP from its custodian and set `ARCHIVE` to its local path. For this release its SHA-256 is `c8a12ab80fa80cca77cad99398d2983a781f84efd5751bd19960886effaa54bc`.

```sh
npm run assets:restore -- "$ARCHIVE"
```

Restore refuses existing bundle directories. It checks every member before installation, runs the same deployment preflight with both overlays enabled and rolls back its installation if that check fails. A missing or mismatched package blocks release. Get a verified copy or return to a compatible checkout. Never edit the pins to bypass a failure.

**Enable both overlays** for subsequent local commands in this shell. These are public release settings. Use the same values for the Vercel build and runtime.

```sh
export PAPERLENS_PHASE_B_OVERLAY=enabled
export PAPERLENS_SPECIAL_QUESTION_OVERLAY_SHA256=dfbb23705666a6ec0a81a04c9629f1e845801054fc57f567b592f89ab854f53c
npm run verify:deploy-bundle
npm run build
```

To exercise the overlays locally, start with `DATA_DIR="$(mktemp -d)" npm start` in this development shell with no production settings. The earlier `env -i` command deliberately clears overlay flags. `npm run build` verifies the bundle, generates Prisma Client and checks the question index mirrors. It cannot recreate missing bundles.

## Environment

Consult `.env.example` for names and `.env.staging.example` for isolated rehearsal settings. Inject secrets through the environment. Keep them out of Git, logs, URLs in documentation and shell arguments.

| Variables | Use |
| --- | --- |
| `HOST`, `PORT`, `DATA_DIR` | Local bind address, port and private development storage |
| `NODE_ENV`, `VERCEL_ENV`, `VERCEL_TARGET_ENV` | Use `NODE_ENV=production` for production preflight. Vercel supplies deployment context. |
| `DATABASE_URL`, `SESSION_SECRET` | Approved PostgreSQL connection with TLS and an independent secret of at least 32 characters per environment |
| `PUBLIC_BASE_URL` | HTTPS origin, for example `https://example.invalid` |
| `OPENAI_API_KEY`, `OPENAI_GRADING_MODEL` | Server-only key and model for grading and live hint or explanation fallbacks. Unset `OPENAI_GRADING_MODEL` or set it to the default `gpt-6.1-terra`. Requests use the standard tier, `reasoning.effort=none` and `max_output_tokens=896`. |
| `PAPERLENS_PUBLIC_BETA_MODE`, `PAPERLENS_FREE_AI_DAILY_LIMIT` | Current settings `true` and `10`. Free AI allowance resets at midnight UTC. |
| `PAPERLENS_ACCESS_CODES` | Secret comma-separated codes. Leave empty to disable redemption. |
| `BILLING_PROVIDER_ENABLED`, `BILLING_ENVIRONMENT` | Keep `false` and `DISABLED`. Payment processing is inactive. |
| `PAPERLENS_RAG_INDEX_DIR`, `RAG_EMBEDDING_PROVIDER_MODULE` | Default `generated/production-rag-index`. Only use a trusted module with a compatible provider index. |
| `PAPERLENS_PHASE_B_OVERLAY`, `PAPERLENS_SPECIAL_QUESTION_OVERLAY_SHA256` | Apply the release settings above. Local candidate previews use `PAPERLENS_UI_CANDIDATE_DIR` and `PAPERLENS_UI_CANDIDATE_SHA256` separately. |
| `KV_REST_API_URL` + `KV_REST_API_TOKEN` or `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` | Optional shared rate limiting. `PAPERLENS_USERS_KEY` and `LEGACY_USERS_JSON` concern legacy storage or migration input. |

## Project Structure

- `public/` contains the browser UI, `assets/9618.js`, `assets/notes-2026.json`, `assets/section-practice-notes-v1.json` and static papers.
- `api/index.js` delegates API traffic to `server.js`. `src/retrieval/` loads verified files and `src/server/` handles server-side services.
- `prisma/` defines dynamic data and migrations, including AI usage and support requests. Question content stays file-backed.
- `scripts/`, `tools/pdf_inspector/` and `tests/` provide validation, evidence extraction and regression tests.

## GitHub Push Checklist

1. Review `git status --short`, `git diff --check` and the staged diff. Exclude runtime bundles, archives, private sources, environment files, local user data and support requests.
2. Run the checks below in a clean shell. For a pull request also run `npm run validate:docs:changed -- --base origin/main` with the base history available.
3. Repeat the suite in a restored checkout before release. GitHub Actions runs the Git-only suite on pull requests and pushes to `main`. The RAG alias subtest reports a skip when the default bundle directory is absent and no custom index is configured. Other corpus-specific tests require their fixtures. A green Git-only run does not certify the release bundle.

```sh
npm run test:documentation-validation
npm run validate:docs -- --mode full
npm test
```

## Vercel GitHub Integration Checklist

Production requires separate approval. The `ignoreCommand` in `vercel.json` skips Git builds on `main`. Branch previews may lack the ignored files. Publish from an isolated, verified checkout with the bundles present and no private files in the upload tree.

1. Confirm the approved commit, Vercel project, domain and production settings. In a private release shell enable both overlays, supply production configuration, then run `npm run verify:env -- --mode production-preflight` and `npm run verify:deploy-bundle`. Stop on any failure.
2. Confirm the Neon project, production branch, backup and pending SQL before switching traffic. Use the approved direct connection for migrations. Apply only reviewed pending migrations with `npm run db:deploy`, then require `npx prisma migrate status` to report an up-to-date schema. Never run development migrations or reset against production.
3. Run `npm run build` and `vercel deploy --prod --skip-domain` from the verified root. Check the remote build logs, then inspect the returned deployment URL with `vercel inspect "$CANDIDATE_URL"` after assigning it to `CANDIDATE_URL`.
4. Check health, readiness, the homepage, `/login`, `/signup` and public search on the candidate. Avoid submitting support forms or spending AI quota. Once verified, run `vercel promote "$CANDIDATE_URL"` and repeat those checks on the production domain. If checks fail, stop promotion or restore the last compatible deployment.
