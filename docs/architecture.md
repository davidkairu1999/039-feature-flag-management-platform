# Architecture and decisions

## Runtime and data model

React/strict TypeScript and FastAPI share `http://127.0.0.1:8039`. A typed client validates responses before updating state. The application factory supplies an owned SQLite database to parameterized services. Vite development uses loopback 5039 with an API proxy. There are no cross-repository runtime dependencies.

| Record | Responsibility |
| --- | --- |
| Metadata | Owner/schema version and one-time seed marker |
| Projects | Stable ID, name, description and UTC creation time |
| Environments | Fixed development/staging values |
| Flags | Stable ID, project/environment/key, description, enabled state, whole-percent rollout, revision and timestamps |
| History | Scoped flag/revision, operation, exact previous/current configuration and timestamp |

Keys are unique within project/environment. History links to the same project, environment and flag, with one event per flag revision. Lists sort by key then ID; history sorts by revision then ID. Owned database handling rejects unrelated existing databases and unsafe paths. Connections close on success or failure.

## HTTP contract

All table routes use `/api`. Health is `/api/health`; generated references are `/openapi.json` and locally served `/docs`. Let `scope` mean `/projects/{project_id}/environments/{environment}`.

| Method and route | Behavior |
| --- | --- |
| GET /projects | List fictional projects |
| POST /projects | Create a bounded name/description record |
| GET /environments | List development/staging |
| GET {scope}/flags?q= | Search keys/descriptions within the exact scope |
| POST {scope}/flags | Create an immutable key and revision-1 history snapshot |
| GET {scope}/flags/{key} | Configuration and complete scoped history |
| PUT {scope}/flags/{key} | Guarded configuration update or current no-op |
| POST {scope}/evaluate | Evaluate a saved flag for a canonical fictional subject |

Project names are 1–80 characters and descriptions up to 240. Flag descriptions allow 1,000 characters; search allows 200. Keys match `^[a-z][a-z0-9_]{0,63}$` exactly. Subject IDs match `^SYN-[A-Z0-9-]{1,24}$`. Noncanonical case/spacing is rejected. Enabled is a strict boolean, rollout a strict whole integer from 0 through 100, and expected revision a strict integer from 1 through 500. Each project/environment holds at most 200 flags, with at most 500 history events per flag.

## Stable evaluation algorithm

Algorithm identifier: **sha256-json-v1**. Build this array in order:

```text
["project100.flags.v1", project_id, environment, flag_key, subject_id]
```

Serialize using Python `json.dumps(values, separators=(',', ':'), ensure_ascii=True)`, encode UTF-8, calculate SHA-256, interpret the **entire** digest as an unsigned big-endian integer, then take modulo 10,000. Threshold is `rollout_percent × 100`; inclusion is strictly `bucket < threshold`.

For `p1/development/new_checkout/SYN-ALPHA`, canonical JSON is:

```json
["project100.flags.v1","p1","development","new_checkout","SYN-ALPHA"]
```

Its bucket is 2,677. In that same scope/key, `SYN-02307` maps to 4,999 and `SYN-07275` to 5,000; a 50% rollout includes the first and excludes the second. These fixed vectors are test expectations, not empirical traffic forecasts.

Reason precedence is missing → disabled → zero_rollout → full_rollout → included/excluded. A valid missing key returns false with deterministic bucket and null configuration/revision/threshold. An unknown project rejects; it does not fabricate a missing flag. Project/environment/key/subject all enter the hash. Revision and configuration do not, preserving assignment while rollout changes. Different scopes change digest input, although modulo bucket collisions remain possible. Python's randomized built-in hash is not used.

## Transactions and frontend state

Creation and updates write the configuration and exact history snapshots in one `BEGIN IMMEDIATE` transaction. Expected revision is checked before no-op detection. Current identical payloads preserve revision, timestamp and history; stale identical requests still reject with 409/latest detail. Failed writes roll back both current configuration and history. Caps reject new mutations without truncating records; a valid no-op at the cap remains allowed.

The frontend keeps saved configuration separate from editable drafts and evaluates only the server's saved state. Evaluation is disabled while configuration edits or an unresolved conflict remain; saving or discarding makes the active saved revision explicit. Scope changes clear obsolete detail/evaluation state; late responses must not replace a newer project/environment selection. Dirty navigation requires explicit discard. A revision conflict preserves the draft and offers comparison followed by explicit reload/discard.

## Local boundaries and trade-offs

Host/Origin checks and a required mutation header protect the same-origin loopback workflow; unrestricted CORS is absent. Descriptions render as text. There is no arbitrary expression evaluator, authenticated administration, public backend or connection to actual production applications.

Whole-percent settings and 10,000 stable buckets keep the policy inspectable; a percentage describes deterministic bucket inclusion rather than guaranteeing an exact fraction of any small subject sample. Bounded history is a local educational record, not a production configuration delivery service. Allow-list overrides, flag deletion and renaming are outside this implementation. Automated checks do not establish personal mastery or security certification.
