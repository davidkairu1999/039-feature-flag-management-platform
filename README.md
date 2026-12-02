# Relay — Feature Flag Management Platform

Project 039 of Project 100, Level 4 — Full-Stack Engineering. A React/TypeScript and FastAPI local configuration workspace with SQLite persistence, project/environment boundaries, optimistic revisions, atomic configuration history and a deterministic evaluation playground.

**Implemented — local verification and source release PASS:** 121 backend tests, 47 frontend tests and eight actual full-stack browser cases. The [`31db9c443bfa987ca5f50aae577cbf38775a8e95`](https://github.com/davidkairu1999/039-feature-flag-management-platform/commit/31db9c443bfa987ca5f50aae577cbf38775a8e95) application revision passed [Full-stack verification — run 46978271242](https://github.com/davidkairu1999/039-feature-flag-management-platform/actions/runs/46978271242). See [release checkpoint](docs/release.md). Personal documentation review, walkthrough and independent practice remain pending.

## Install and run

Use Python 3.12 and Node 24.22.3 (`.nvmrc`). Dependencies remain in project-local environments.

```sh
python3.12 -m venv backend/.venv
backend/.venv/bin/python -m pip install -r backend/requirements-dev.txt
backend/.venv/bin/python -m pip install --no-build-isolation -e backend
cd frontend
npm ci
npm run build
cd ..
backend/.venv/bin/python -m flags --db .data/flags.sqlite --frontend frontend/dist --port 8039 --seed
```

Open `http://127.0.0.1:8039`. The frontend and API share that loopback origin. The seed creates two fictional projects and seven flags across development/staging once; later changes persist on restart. For frontend development, keep the backend running and run `npm run dev` inside `frontend`; Vite binds loopback port 5039 and proxies `/api`.

## Configuration and evaluation

Create projects and flags, filter by project/environment, search key/description, edit description/enabled/whole-percent rollout and inspect revision history. Keys are immutable and unique within a project/environment. Expected revisions reject stale updates with 409; current identical configurations are no-ops. A changed configuration and its previous/current history snapshot commit in one transaction.

Evaluation uses saved configuration. It hashes a documented canonical JSON array containing the project ID, environment, flag key and fictional subject ID with SHA-256, maps the full digest into 10,000 buckets and compares `bucket < rollout_percent × 100`. Missing/disabled flags and zero-percent rollouts safely return false; an enabled 100-percent rollout returns true. The same inputs retain the same bucket across processes and configuration revisions.

Only canonical fictional subject IDs such as `SYN-ALPHA` are accepted. No arbitrary code/expressions run, and no actual applications or production feature changes are connected. This is a local educational control panel with no public backend or authentication.

Explicit fictional allow-list overrides with documented precedence and history are deliberately unimplemented independent practice. There are no flag rename or deletion endpoints.

## Verify

```sh
cd backend
.venv/bin/ruff check --config pyproject.toml . ../scripts
.venv/bin/ruff format --config pyproject.toml --check . ../scripts
.venv/bin/pytest --cov=flags --cov-branch --cov-report=term-missing --cov-report=json
.venv/bin/python -m pip check
.venv/bin/pip-audit --disable-pip --no-deps -r requirements-dev.txt
.venv/bin/python -m build --no-isolation
cd ..
backend/.venv/bin/python scripts/verify_wheel.py
cd frontend
npm ci
npm run lint
npm run typecheck
npm test
npm run build
PLAYWRIGHT_BROWSERS_PATH=../.qa/browsers npx playwright install chromium
npm run test:e2e
npm audit
```

Playwright owns an isolated real backend/database at port 8039; leave that port free. Pristine screenshots precede configuration mutations. CI installs Chromium's required system dependencies. Installed-wheel verification uses a fresh environment and actual HTTP.

See [architecture](docs/architecture.md), [verification](docs/verification.md), [demonstration](docs/demo.md), [learning guide](docs/learning-guide.md) and [project report](docs/project-report.md). Generated local API references are `/docs` and `/openapi.json`.
