# Learning guide

Personal documentation review, walkthrough and independent practice remain pending. Passing implementation checks do not establish learner mastery or a Completed milestone.

## Read in order

1. `backend/src/flags/models.py`: canonical keys/subjects, strict booleans/percentages and revisions.
2. `backend/src/flags/db.py`: scoped uniqueness, history linkage and transaction lifecycle.
3. `backend/src/flags/evaluation.py` and `service.py`: canonical hashing, safe defaults, no-op checks and atomic snapshots.
4. `backend/src/flags/app.py`: scoped routes and local request boundaries.
5. `frontend/src/api.ts` and configuration/evaluation state: runtime validation, saved-versus-draft behavior and scope changes.
6. Backend known-vector/process/rollback tests and `frontend/e2e/flags.spec.ts`: distinguish deterministic invariants from real browser workflows.

## Predict and debug

- At 50%, predict results for buckets 4,999 and 5,000. Explain the strict comparison.
- Disable a 100% flag. Explain which reason wins and why the result remains false.
- Evaluate a valid missing key, then an unknown project. Compare response semantics.
- Change a rollout percentage without changing subject or scope. Verify the bucket stays fixed while the threshold changes.
- Use the same key/subject in another project or environment. Inspect canonical bytes rather than assuming different buckets can never collide.
- Send the current saved configuration twice, then send it with an old expected revision. Predict revisions/history and HTTP responses.
- Fail history recording after changing a flag. Verify current configuration and audit snapshots both roll back.
- Edit a local draft without saving and explain why the UI disables evaluation. Discard or save, then identify the exact saved revision returned by the server.
- Delay a response from one environment while switching to another. Explain which state the UI must discard.

## Interview prompts

- Why does Python's built-in hash fail this persistence requirement?
- Why document canonical serialization as part of the algorithm?
- Why hash scope and subject but exclude current rollout/revision?
- Why does a 50% rollout not guarantee half of three sample users are included?
- What is the difference between a missing flag and an invalid/unknown scope?
- Why must current configuration and history be written atomically?
- How does the UI avoid presenting unsaved configuration as a live evaluation result?

## Reserved independent challenge — unimplemented

Add **explicit fictional allow-list overrides with documented precedence, audit history and tests**. Define how overrides interact with missing/disabled flags and rollout percentage. Enforce scope boundaries, preserve exact history and test precedence, revision conflicts and rollback. Keep subjects fictional and do not connect to actual production applications.

Allow-list behavior is absent from the delivered implementation. Do not mark this exercise or personal learning flags complete until the learner independently implements and explains it.
