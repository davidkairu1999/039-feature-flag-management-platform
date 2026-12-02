# Verification record

Date: **2026-12-02**. Local implementation checks **PASS**; source publication and matching CI are pending. All projects, configurations and subject identifiers are fictional; tests use isolated local databases.

| Check | Actual result |
| --- | --- |
| Backend tests and measured coverage | PASS — 121 pytest tests; 416/435 statements (95.63%) and 88/94 branches (93.62%) |
| Backend lint/format/consistency/audit | PASS — Ruff lint/format on 15 files; pip check; all 52 pinned packages audited, zero known vulnerabilities |
| Source/wheel builds and clean installed-wheel verification | PASS — no-isolation sdist/wheel; fresh isolated install and real CLI HTTP/restart checks |
| Frontend tests and measured coverage | PASS — 47 Vitest tests in three files; statements 373/391 (95.39%), branches 330/357 (92.43%), functions 114/122 (93.44%), lines 118/118 (100%) |
| Frontend install/lint/typecheck/build/audit | PASS — npm ci (207 installed/208 audited), ESLint, strict TypeScript, production build and npm audit (zero vulnerabilities) |
| Actual full-stack browser workflows | PASS — eight Chromium tests in 8.7 seconds against the production frontend and real FastAPI/SQLite backend |
| Three-width keyboard/axe/overflow checks | PASS — 375/768/1440px; zero axe violations, no page errors/document overflow; skip link, initial dialog focus and Escape |
| Actual screenshots and visual review | PASS — all three actual PNGs captured and visually inspected independently by the browser reviewer and root reviewer |

The [README](../README.md#verify) provides reproducible commands. The backend unit suite measures all application/database/model/service/evaluation code at 100%; its 19 CLI statements and six CLI branches are not unit-executed. The separate installed-wheel check imports from site-packages outside the source tree, verifies known vectors in independent processes with different `PYTHONHASHSEED` values, and exercises actual HTTP configurations/history, current no-op, stale/duplicate requests, boundary/safe-default evaluation and restart persistence. Local Python is 3.12.14. Raw backend coverage is generated at `backend/coverage.json`; the local audit report is `.qa/backend-audit.json`.

Local frontend checks used Node 24.22.3. The 47 unit cases comprise 16 API validation/request tests, 20 component tests and 11 application tests; their scope includes runtime response invariants, canonical inputs, draft/conflict behavior, saved evaluation, stale-response handling and scope changes. Coverage is the Vitest V8 measurement, separate from browser execution.

## Browser scope

Playwright owns a disposable SQLite database and serves the production frontend through the actual FastAPI backend on loopback port 8039. Pristine screenshots precede configuration mutations. The eight passing cases cover:
1. Three viewport cases verify pristine development flags, keyboard navigation, dialog focus/Escape, axe, overflow and page errors. Each evaluates `new_checkout/SYN-ALPHA` through actual HTTP and asserts bucket 2,677, threshold 5,000, included/true and revision 1 before capture.
2. Boundary/default behavior verifies exact buckets 4,999 included and 5,000 excluded at 50%, buckets 0/9,999, disabled/zero/full settings, safe missing configuration and repeat/reload consistency. Exact result label/value pairs match the server response.
3. Search and scope switching prove project/environment independence, staging's two saved snapshots, cleared evaluation results and history table/API agreement.
4. Project/flag creation and updates prove draft evaluation is disabled, discard/save behavior, stable assignment after configuration changes, exact history snapshots, current no-op, guarded dirty navigation and persisted reload.
5. Conflict recovery retains a stale draft, explicitly reloads the latest configuration, and submits concurrent real requests that yield one 200 and one 409 with one added history event. Duplicate keys and stale no-ops leave saved detail unchanged.
6. Deliberate network failures during list/save/evaluation preserve drafts and recover through actual requests.

Successful operations use actual HTTP and SQLite; interception only simulates failure. The final run used `index-sxyhHkOo.js` and `index-Can-1dlj.css`. The server shut down cleanly, leaving zero `.qa/browser-*` temporary database directories. Initial contrast and form-label findings were corrected before this passing run. The mobile history table deliberately scrolls within its region; the document does not overflow. See [actual screenshots](demo.md#screenshots).

## Implementation review

Independent source review covered canonical compact JSON and the entire SHA-256 digest, reason precedence, scoped uniqueness/history linkage, revision checks before no-op comparison, write transactions and consistent read snapshots, owned database rejection, and frontend draft/scope handling. Direct model probes rejected trailing-newline keys and subjects. This is a bounded implementation review, not a security certification.

## Evidence boundaries

Coverage measures executed code, not correctness. Dependency audits concern known advisories at run time. Automated accessibility checks cover configured cases and do not establish complete conformance. There is no public backend, arbitrary code execution, actual production flag delivery or security certification.

| Release evidence | State |
| --- | --- |
| Public repository and ownership | Pending |
| Verified application commit and matching CI | Pending |
| Portfolio/index integration | Pending; tracked separately in the consolidated batch report |

Personal review, walkthrough and independent allow-list practice remain pending.
