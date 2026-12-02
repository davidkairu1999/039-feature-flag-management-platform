# Synthetic Feature Flag API

Python 3.12 and FastAPI serve scoped flags and immutable configuration snapshots
in owned SQLite databases. No actual application or production flags are changed.

```sh
python3.12 -m venv .venv
.venv/bin/python -m pip install -e . -r requirements-dev.txt
.venv/bin/python -m flags --db .data/flags.sqlite3 --port 8039 --seed --frontend ../frontend/dist
```

Open http://127.0.0.1:8039. Local API reference: `/docs`; OpenAPI: `/openapi.json`.
Mutations and evaluation POSTs require an allowed `Origin`, the
`X-Requested-With: Project100` header and JSON. Updates require strict expected
revisions; stale requests conflict before no-op checks. Each changed configuration
and its exact previous/current history snapshot commit atomically. Per environment
limits are 200 flags; per flag limits are 500 revisions. No-op requests at the
current revision remain valid at the limit. History is never silently truncated.

The `sha256-json-v1` algorithm hashes UTF-8 bytes of compact ASCII JSON:
`["project100.flags.v1", project_id, environment, flag_key, subject_id]`.
The full unsigned SHA-256 integer modulo 10000 yields a bucket from 0 to 9999.
Threshold is the whole rollout percentage multiplied by 100; enabled flags match
when bucket < threshold. Missing flags return false and a deterministic bucket,
with null configuration/revision/threshold. Disabled flags always return false.
Identifiers are canonical ASCII; changing configuration does not alter the hash.
Scope identifiers affect the input but do not prevent modulo-bucket collisions.
No arbitrary expressions, real integrations, or allow-list overrides are present.
