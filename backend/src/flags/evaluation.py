"""Versioned, process-independent rollout buckets; no expressions are executed."""

import hashlib
import json

ALGORITHM = "sha256-json-v1"


def bucket_for(
    project_id: str, environment: str, flag_key: str, subject_id: str
) -> int:
    """Hash canonical ASCII identifiers using the entire SHA-256 digest."""
    payload = json.dumps(
        ["project100.flags.v1", project_id, environment, flag_key, subject_id],
        separators=(",", ":"),
        ensure_ascii=True,
    ).encode("utf-8")
    return int.from_bytes(hashlib.sha256(payload).digest(), "big") % 10000
