# Local demonstration

Relay uses a real local FastAPI API and SQLite database for fictional feature configuration. Evaluations operate on saved records and synthetic subjects; nothing changes an actual production application.

## Start and inspect

Follow the [README installation](../README.md#install-and-run), then run:

```sh
backend/.venv/bin/python -m flags --db .data/flags.sqlite --frontend frontend/dist --port 8039 --seed
```

Open `http://127.0.0.1:8039`. A fresh seed contains Demo storefront and Practice workspace, with seven flags across development/staging. Demo storefront/development has new_checkout enabled at 50%, compact_navigation disabled at 100%, and search_preview enabled at 0%.

## Reproducible walkthrough

1. Select Demo storefront/development, open new_checkout and inspect its saved revision/history.
2. Evaluate `SYN-02307`: bucket 4,999 is included at threshold 5,000. Evaluate `SYN-07275`: bucket 5,000 is excluded.
3. Evaluate a valid missing key, disabled compact_navigation and zero-rollout search_preview; each returns false for its documented reason.
4. Switch to staging, where compact_navigation is enabled at 100%, then compare the same key across projects/environments.
5. Create a separate fictional project/flag. Change enabled/rollout/description and inspect exact previous/current history snapshots.
6. Edit without saving and confirm evaluation is disabled with a save/discard explanation. Discard to evaluate the saved state, or save explicitly and compare the unchanged bucket with the new threshold/revision.
7. Use a second update to make a local draft stale. Preserve it on 409, compare and explicitly reload. Retry a failed request and reload to verify persistence.

Local verification passed 121 backend tests, 47 frontend tests and eight actual full-stack browser cases (8.7 seconds); scope and limitations are recorded in [verification](verification.md). **Implemented — source release PASS.** The [`31db9c443bfa987ca5f50aae577cbf38775a8e95`](https://github.com/davidkairu1999/039-feature-flag-management-platform/commit/31db9c443bfa987ca5f50aae577cbf38775a8e95) application revision passed [Full-stack verification — run 46978271242](https://github.com/davidkairu1999/039-feature-flag-management-platform/actions/runs/46978271242). CI repeated all 121 backend, 47 frontend and eight browser cases. See [release checkpoint](release.md); shared integration was pending at that checkpoint and is tracked separately in the consolidated batch report. Explicit fictional allow-list overrides remain unimplemented independent practice.

## Screenshots

These actual captures use pristine seeded configurations, with the read-only `new_checkout/SYN-ALPHA` result shown: true/included, bucket 2,677, threshold 5,000 and saved revision 1. All three were visually inspected independently by the browser reviewer and root reviewer. The mobile history table intentionally scrolls within its region.

| Viewport | Actual PNG dimensions | Evidence |
| --- | --- | --- |
| Mobile | 375 × 3,880 | [Screenshot](screenshots/flags-375.png) |
| Tablet | 768 × 2,599 | [Screenshot](screenshots/flags-768.png) |
| Desktop | 1,440 × 2,087 | [Screenshot](screenshots/flags-1440.png) |

## Limits

The app remains local and fictional, without authentication, public deployment, arbitrary expressions, production connections or allow-list overrides. There are no flag deletion/rename endpoints. Bucket inclusion is deterministic and does not promise an exact traffic percentage for a small sample.
