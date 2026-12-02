import json
import os
import sqlite3
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier, Event

import pytest
from fastapi.testclient import TestClient

from flags import create_app
from flags.evaluation import bucket_for
from flags.models import FlagInput, FlagUpdate
from flags.service import config_of

from .conftest import HEADERS, ORIGIN

BASE = "/api/projects/p1/environments/development"
BODY = {
    "key": "synthetic_flag",
    "description": "Fictional configuration",
    "enabled": True,
    "rollout_percent": 40,
}


def seeded(app):
    app.state.flags.seed()
    return app.state.flags


def update_body(detail, **changes):
    flag = detail["flag"]
    return (
        {key: flag[key] for key in ("description", "enabled", "rollout_percent")}
        | {"expected_revision": flag["revision"]}
        | changes
    )


def evaluate(client, subject="SYN-ALPHA", key="new_checkout", base=BASE):
    return client.post(
        base + "/evaluate", json={"flag_key": key, "subject_id": subject}
    )


def test_health_docs_projects_and_environments(client):
    assert client.get("/api/health").json() == {
        "status": "ok",
        "application": "project100-flags",
        "schema_version": 1,
    }
    assert (
        client.get("/openapi.json").json()["info"]["title"]
        == "Project 039 · Feature Flag Management Platform"
    )
    assert "never executes expressions" in client.get("/docs").text
    assert client.get("/api/projects").json() == []
    assert client.get("/api/environments").json() == [
        {"id": "development", "name": "Development"},
        {"id": "staging", "name": "Staging"},
    ]
    project = client.post(
        "/api/projects", json={"name": "  New fictional project  ", "description": ""}
    ).json()
    assert project["name"] == "New fictional project"
    assert (
        client.get(
            f"/api/projects/{project['id']}/environments/development/flags"
        ).json()
        == []
    )


@pytest.mark.parametrize(
    "body",
    [
        {"name": "", "description": ""},
        {"name": " \n", "description": ""},
        {"name": "x" * 81, "description": ""},
        {"name": True, "description": ""},
        {"name": "Room", "description": "x" * 241},
        {"name": "Room", "description": None},
        {"name": "Room", "description": "", "id": "injected"},
    ],
)
def test_invalid_projects(client, body):
    assert client.post("/api/projects", json=body).status_code == 422
    assert client.get("/api/projects").json() == []


def test_exact_seed_flags_and_history(client, app):
    seeded(app)
    assert [p["id"] for p in client.get("/api/projects").json()] == ["p1", "p2"]
    assert [f["id"] for f in client.get(BASE + "/flags").json()] == ["f2", "f1", "f3"]
    path = "/api/projects/p1/environments/staging/flags/new_checkout"
    detail = client.get(path).json()
    assert detail["flag"]["id"] == "f4" and detail["flag"]["revision"] == 2
    assert [e["id"] for e in detail["history"]] == ["f4-history-1", "f4-history-2"]
    assert detail["history"][0]["previous"] is None
    assert detail["history"][1]["previous"] == detail["history"][0]["current"]
    assert detail["history"][1]["previous"]["enabled"] is False
    assert detail["history"][1]["current"] == config_of(detail["flag"])
    assert detail["flag"]["updated_at"] == "2026-12-01T12:05:00Z"


@pytest.mark.parametrize(
    "project,environment,key,subject,expected",
    [
        ("p1", "development", "new_checkout", "SYN-ALPHA", 2677),
        ("p1", "staging", "new_checkout", "SYN-ALPHA", 2266),
        ("p2", "development", "new_checkout", "SYN-ALPHA", 3043),
        ("p1", "development", "compact_navigation", "SYN-ALPHA", 8445),
        ("p1", "development", "new_checkout", "SYN-00135", 0),
        ("p1", "development", "new_checkout", "SYN-02307", 4999),
        ("p1", "development", "new_checkout", "SYN-07275", 5000),
        ("p1", "development", "new_checkout", "SYN-03273", 9999),
    ],
)
def test_hardcoded_known_buckets(project, environment, key, subject, expected):
    assert bucket_for(project, environment, key, subject) == expected


def test_exact_canonical_serialization_and_entire_digest(monkeypatch):
    from hashlib import sha256

    import flags.evaluation as module

    expected = b'["project100.flags.v1","p1","development","new_checkout","SYN-ALPHA"]'
    digest = "02a0bbaebadc3d9dbffabc1a856d4e18d53116a0a1991c5dd1cadf44fba010d5"
    actual_sha = sha256

    def checked_sha(payload):
        assert payload == expected
        result = actual_sha(payload)
        assert result.hexdigest() == digest
        return result

    monkeypatch.setattr(module.hashlib, "sha256", checked_sha)
    assert module.bucket_for("p1", "development", "new_checkout", "SYN-ALPHA") == 2677


def test_separate_processes_ignore_python_hash_randomization():
    code = (
        "from flags.evaluation import bucket_for; import json,os; "
        "print(json.dumps({'bucket':bucket_for('p1','development',"
        "'new_checkout','SYN-02307'),'seed':os.environ['PYTHONHASHSEED']}))"
    )
    results = []
    for seed in ["1", "8675309"]:
        environment = os.environ.copy()
        environment["PYTHONHASHSEED"] = seed
        output = subprocess.check_output(
            [sys.executable, "-c", code], env=environment, text=True
        )
        results.append(json.loads(output))
    assert results == [
        {"bucket": 4999, "seed": "1"},
        {"bucket": 4999, "seed": "8675309"},
    ]


def test_fifty_percent_exact_boundary_and_evaluation_is_read_only(client, app):
    seeded(app)
    before = client.get(BASE + "/flags/new_checkout").json()
    inside = evaluate(client, "SYN-02307").json()
    outside = evaluate(client, "SYN-07275").json()
    assert (
        inside["bucket"],
        inside["threshold"],
        inside["result"],
        inside["reason"],
    ) == (4999, 5000, True, "included")
    assert (
        outside["bucket"],
        outside["threshold"],
        outside["result"],
        outside["reason"],
    ) == (5000, 5000, False, "excluded")
    assert inside["algorithm"] == "sha256-json-v1" and inside["revision"] == 1
    assert client.get(BASE + "/flags/new_checkout").json() == before


def test_zero_full_disabled_precedence_and_stable_bucket_across_changes(client, app):
    seeded(app)
    path = BASE + "/flags/new_checkout"
    detail = client.get(path).json()
    for enabled, percent, result, reason in [
        (True, 0, False, "zero_rollout"),
        (True, 100, True, "full_rollout"),
        (False, 100, False, "disabled"),
        (False, 0, False, "disabled"),
    ]:
        detail = client.put(
            path,
            json=update_body(
                detail,
                enabled=enabled,
                rollout_percent=percent,
                description=f"Synthetic {reason}",
            ),
        ).json()
        for subject, bucket in [("SYN-00135", 0), ("SYN-03273", 9999)]:
            outcome = evaluate(client, subject).json()
            assert outcome["bucket"] == bucket and outcome["result"] is result
            assert outcome["reason"] == reason and outcome["threshold"] == percent * 100
            assert outcome["revision"] == detail["flag"]["revision"]
    assert len(client.get(path).json()["history"]) == 5


def test_missing_flag_safe_default_but_unknown_project_rejected(client, app):
    seeded(app)
    result = evaluate(client, key="missing_flag").json()
    assert result["result"] is False and result["reason"] == "missing"
    assert (
        result["enabled"]
        is result["rollout_percent"]
        is result["revision"]
        is result["threshold"]
        is None
    )
    assert 0 <= result["bucket"] < 10000
    assert evaluate(client, key="missing_flag").json() == result
    assert client.get(BASE + "/flags/missing_flag").status_code == 404
    assert (
        client.put(
            BASE + "/flags/missing_flag",
            json={
                "description": "",
                "enabled": False,
                "rollout_percent": 0,
                "expected_revision": 1,
            },
        ).status_code
        == 404
    )
    missing_base = "/api/projects/missing/environments/development"
    assert client.get(missing_base + "/flags").status_code == 404
    assert client.get(missing_base + "/flags/new_checkout").status_code == 404
    assert client.post(missing_base + "/flags", json=BODY).status_code == 404
    assert evaluate(client, base=missing_base).status_code == 404


def test_create_update_snapshot_history_duplicate_and_immutable_key(client, app):
    seeded(app)
    created = client.post(BASE + "/flags", json=BODY)
    assert created.status_code == 201
    original = created.json()
    assert (
        original["flag"]["revision"] == 1 and original["history"][0]["previous"] is None
    )
    assert original["history"][0]["current"] == config_of(original["flag"])
    path = BASE + "/flags/synthetic_flag"
    changed = client.put(
        path,
        json=update_body(
            original,
            enabled=False,
            rollout_percent=87,
            description="Changed description",
        ),
    ).json()
    assert changed["flag"]["revision"] == 2 and len(changed["history"]) == 2
    assert changed["flag"]["created_at"] == original["flag"]["created_at"]
    assert changed["history"][-1]["previous"] == config_of(original["flag"])
    assert changed["history"][-1]["current"] == config_of(changed["flag"])
    assert changed["history"][0] == original["history"][0]
    duplicate = client.post(BASE + "/flags", json=BODY)
    assert duplicate.status_code == 409 and duplicate.json()["latest"] == changed
    assert client.put(path, json=update_body(changed, key="renamed")).status_code == 422
    assert client.request("DELETE", path, json={}).status_code == 405
    assert client.get(path).json() == changed


def test_noop_keeps_timestamp_and_history_stale_same_fields_conflict(client, app):
    seeded(app)
    path = BASE + "/flags/new_checkout"
    before = client.get(path).json()
    assert client.put(path, json=update_body(before)).json() == before
    changed = client.put(path, json=update_body(before, rollout_percent=90)).json()
    response = client.put(path, json=update_body(changed, expected_revision=1))
    assert response.status_code == 409 and response.json()["latest"] == changed
    assert client.get(path).json() == changed


def test_environment_project_isolation_and_same_keys_allowed(client, app):
    seeded(app)
    paths = [
        BASE,
        "/api/projects/p1/environments/staging",
        "/api/projects/p2/environments/development",
        "/api/projects/p2/environments/staging",
    ]
    before = [client.get(path + "/flags").json() for path in paths]
    assert [len(rows) for rows in before] == [3, 2, 1, 1]
    for path in paths:
        assert client.post(path + "/flags", json=BODY).status_code == 201
    original = client.get(BASE + "/flags/synthetic_flag").json()
    assert (
        client.put(
            BASE + "/flags/synthetic_flag", json=update_body(original, enabled=False)
        ).status_code
        == 200
    )
    for path in paths[1:]:
        assert (
            client.get(path + "/flags/synthetic_flag").json()["flag"]["enabled"] is True
        )
        assert (
            client.get(path + "/flags/synthetic_flag").json()["flag"]["revision"] == 1
        )
    assert (
        client.get(
            "/api/projects/p2/environments/development/flags/search_preview"
        ).status_code
        == 404
    )
    assert (
        evaluate(client, key="search_preview", base=paths[2]).json()["reason"]
        == "missing"
    )
    assert evaluate(client, base=paths[1]).json()["bucket"] == 2266
    assert evaluate(client, base=paths[2]).json()["bucket"] == 3043


@pytest.mark.parametrize(
    "key",
    [
        "",
        "Bad_key",
        "9starts_digit",
        "with-hyphen",
        " white",
        "trailing ",
        "line\n",
        "line\r",
        "line\u2028",
        "x" * 65,
        "café",
        "__import__",
        True,
    ],
)
def test_noncanonical_keys_rejected(client, app, key):
    seeded(app)
    assert client.post(BASE + "/flags", json={**BODY, "key": key}).status_code == 422
    assert evaluate(client, key=key).status_code == 422
    assert len(client.get(BASE + "/flags").json()) == 3


@pytest.mark.parametrize(
    "subject",
    [
        "",
        "real-user",
        "syn-ALPHA",
        "SYN-lower",
        "SYN-A B",
        "SYN-A/",
        " SYN-A",
        "SYN-A\n",
        "SYN-A\r",
        "SYN-A\u2028",
        "SYN-" + "A" * 25,
        "SYN-é",
        1,
    ],
)
def test_noncanonical_subjects_rejected(client, app, subject):
    seeded(app)
    assert evaluate(client, subject).status_code == 422


@pytest.mark.parametrize(
    "field,value",
    [
        ("enabled", 1),
        ("enabled", "true"),
        ("enabled", None),
        ("rollout_percent", True),
        ("rollout_percent", 50.0),
        ("rollout_percent", "50"),
        ("rollout_percent", -1),
        ("rollout_percent", 101),
        ("description", "x" * 1001),
        ("description", None),
        ("description", "bad\x00value"),
        ("allowlist", ["SYN-ALPHA"]),
        ("expression", "__import__('os')"),
    ],
)
def test_strict_configuration_and_no_expression_surface(client, app, field, value):
    seeded(app)
    assert client.post(BASE + "/flags", json={**BODY, field: value}).status_code == 422
    assert len(client.get(BASE + "/flags").json()) == 3


@pytest.mark.parametrize("revision", [True, 1.0, "1", 0, -1, 501, None])
def test_strict_expected_revision(client, app, revision):
    seeded(app)
    before = client.get(BASE + "/flags/new_checkout").json()
    assert (
        client.put(
            BASE + "/flags/new_checkout",
            json=update_body(before, expected_revision=revision),
        ).status_code
        == 422
    )
    assert client.get(BASE + "/flags/new_checkout").json() == before


def test_environment_path_validation_search_and_plaintext(client, app):
    seeded(app)
    for environment in ["production", "Development", "staging "]:
        base = f"/api/projects/p1/environments/{environment}"
        assert client.get(base + "/flags").status_code == 422
        assert client.post(base + "/flags", json=BODY).status_code == 422
        assert evaluate(client, base=base).status_code == 422
    assert client.get(BASE + "/flags/BadKey").status_code == 422
    assert client.get(BASE + "/flags?q=" + "x" * 201).status_code == 422
    assert [f["id"] for f in client.get(BASE + "/flags?q=CHECKOUT").json()] == ["f1"]
    assert client.get(BASE + "/flags?q=%25").json() == []
    content = " Café 東京 📝 <script>literal</script>\n"
    response = client.post(
        BASE + "/flags", json={**BODY, "description": content}
    ).json()
    assert response["flag"]["description"] == content
    assert client.get(BASE + "/flags?q=CAFÉ").json() == [response["flag"]]
    assert (
        client.post(
            BASE + "/evaluate",
            json={
                "flag_key": "new_checkout",
                "subject_id": "SYN-ALPHA",
                "expression": "code",
            },
        ).status_code
        == 422
    )


@pytest.mark.parametrize("location", ["project", "flag"])
def test_surrogate_text_rejected(client, app, location):
    seeded(app)
    path, body = (
        ("/api/projects", {"name": "bad\ud800text", "description": ""})
        if location == "project"
        else (BASE + "/flags", {**BODY, "description": "bad\ud800text"})
    )
    response = client.post(
        path, content=json.dumps(body), headers={"Content-Type": "application/json"}
    )
    assert response.status_code == 422 and response.json()["detail"]
    assert len(client.get(BASE + "/flags").json()) == 3


def test_synchronized_same_revision_edits_one_winner(client, app):
    seeded(app)
    original = client.get(BASE + "/flags/new_checkout").json()
    barrier = Barrier(2)

    def attempt(percent):
        with TestClient(app, base_url=ORIGIN, headers=HEADERS) as other:
            barrier.wait(timeout=5)
            return other.put(
                BASE + "/flags/new_checkout",
                json=update_body(original, rollout_percent=percent),
            )

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(attempt, [30, 70]))
    assert sorted(r.status_code for r in results) == [200, 409]
    winner = next(r.json() for r in results if r.status_code == 200)
    assert next(r.json()["latest"] for r in results if r.status_code == 409) == winner
    assert winner["flag"]["revision"] == len(winner["history"]) == 2


def test_synchronized_duplicate_keys_create_one_flag(client, app):
    seeded(app)
    barrier = Barrier(2)

    def attempt(_):
        with TestClient(app, base_url=ORIGIN, headers=HEADERS) as other:
            barrier.wait(timeout=5)
            return other.post(BASE + "/flags", json=BODY)

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(attempt, range(2)))
    assert sorted(r.status_code for r in results) == [201, 409]
    winner = next(r.json() for r in results if r.status_code == 201)
    assert next(r.json()["latest"] for r in results if r.status_code == 409) == winner
    assert len(client.get(BASE + "/flags").json()) == 4


@pytest.mark.parametrize("operation", ["create", "update"])
def test_late_history_failure_rolls_back_configuration(client, app, operation):
    service = seeded(app)
    before = client.get(BASE + "/flags/new_checkout").json()
    listing = client.get(BASE + "/flags").json()
    with service.database.connect(write=True) as conn:
        conn.execute(
            "CREATE TRIGGER fail_history BEFORE INSERT ON history "
            "BEGIN SELECT RAISE(ABORT,'injected late failure'); END"
        )
    with pytest.raises(sqlite3.IntegrityError):
        if operation == "create":
            service.create_flag("p1", "development", FlagInput(**BODY))
        else:
            service.update_flag(
                "p1",
                "development",
                "new_checkout",
                FlagUpdate(
                    **update_body(
                        before, enabled=False, rollout_percent=0, description="Rollback"
                    )
                ),
            )
    assert client.get(BASE + "/flags/new_checkout").json() == before
    assert client.get(BASE + "/flags").json() == listing
    assert evaluate(client).json()["revision"] == 1


def test_detail_history_and_config_share_read_snapshot(app):
    service = seeded(app)
    before = service.detail("p1", "development", "new_checkout")
    with service.database._connection() as conn:
        assert conn.execute("PRAGMA journal_mode=WAL").fetchone()[0] == "wal"
    read_started, committed = Event(), Event()
    original = service._flag

    def paused_flag(conn, project_id, environment, key):
        flag = original(conn, project_id, environment, key)
        read_started.set()
        assert committed.wait(timeout=5)
        return flag

    service._flag = paused_flag

    def write():
        assert read_started.wait(timeout=5)
        with service.database.connect(write=True) as conn:
            conn.execute("UPDATE flags SET enabled=0,revision=2 WHERE id='f1'")
            current = {**before["flag"], "enabled": False, "revision": 2}
            service._record(
                conn, current, config_of(before["flag"]), config_of(current)
            )
        committed.set()

    with ThreadPoolExecutor(max_workers=2) as pool:
        writer = pool.submit(write)
        result = pool.submit(
            service.detail, "p1", "development", "new_checkout"
        ).result(timeout=8)
        writer.result(timeout=8)
    service._flag = original
    assert result == before
    latest = service.detail("p1", "development", "new_checkout")
    assert latest["flag"]["revision"] == len(latest["history"]) == 2
    assert latest["flag"]["enabled"] is False


def test_history_cap_allows_noop_but_not_stale_or_changed(client, app):
    service = seeded(app)
    before = client.get(BASE + "/flags/new_checkout").json()
    config = json.dumps(config_of(before["flag"]))
    with service.database.connect(write=True) as conn:
        conn.executemany(
            "INSERT INTO history VALUES (?,?,?,?,?,?,?,?,?)",
            [
                (
                    f"event{i}",
                    "p1",
                    "development",
                    "f1",
                    i,
                    "updated",
                    config,
                    config,
                    "synthetic",
                )
                for i in range(2, 501)
            ],
        )
        conn.execute("UPDATE flags SET revision=500 WHERE id='f1'")
    latest = client.get(BASE + "/flags/new_checkout").json()
    assert (
        client.put(BASE + "/flags/new_checkout", json=update_body(latest)).json()
        == latest
    )
    assert (
        client.put(
            BASE + "/flags/new_checkout", json=update_body(latest, enabled=False)
        ).status_code
        == 422
    )
    assert (
        client.put(
            BASE + "/flags/new_checkout",
            json=update_body(latest, expected_revision=499),
        ).status_code
        == 409
    )
    assert client.get(BASE + "/flags/new_checkout").json() == latest
    with (
        pytest.raises(sqlite3.IntegrityError, match="history limit"),
        service.database.connect(write=True) as conn,
    ):
        conn.execute(
            "INSERT INTO history VALUES "
            "('overflow','p1','development','f1',500,'updated','{}','{}','now')"
        )


def test_environment_flag_cap_scoped_to_project_and_environment(client, app):
    service = seeded(app)
    with service.database.connect(write=True) as conn:
        conn.executemany(
            "INSERT INTO flags VALUES (?,?,?,?,?,?,?,?,?,?)",
            [
                (
                    f"extra{i}",
                    "p1",
                    "development",
                    f"extra_{i:03}",
                    "",
                    0,
                    0,
                    1,
                    "now",
                    "now",
                )
                for i in range(197)
            ],
        )
    assert len(client.get(BASE + "/flags").json()) == 200
    assert client.post(BASE + "/flags", json=BODY).status_code == 422
    assert (
        client.post(BASE + "/flags", json={**BODY, "key": "new_checkout"}).status_code
        == 409
    )
    assert (
        client.post(
            "/api/projects/p1/environments/staging/flags", json=BODY
        ).status_code
        == 201
    )
    assert (
        client.post(
            "/api/projects/p2/environments/development/flags", json=BODY
        ).status_code
        == 201
    )
    with (
        pytest.raises(sqlite3.IntegrityError, match="flag limit"),
        service.database.connect(write=True) as conn,
    ):
        conn.execute(
            "INSERT INTO flags VALUES "
            "('overflow','p1','development','overflow','',0,0,1,'now','now')"
        )


def test_scoped_history_fk_uniqueness_and_config_constraints(client, app):
    service = seeded(app)
    before = client.get(BASE + "/flags/new_checkout").json()
    for project, environment in [("p2", "development"), ("p1", "staging")]:
        with (
            pytest.raises(sqlite3.IntegrityError, match="FOREIGN KEY"),
            service.database.connect(write=True) as conn,
        ):
            conn.execute("DELETE FROM history WHERE flag_id='f1'")
            conn.execute(
                "INSERT INTO history VALUES (?,?,?,?,?,?,?,?,?)",
                (
                    "foreign",
                    project,
                    environment,
                    "f1",
                    1,
                    "created",
                    None,
                    "{}",
                    "now",
                ),
            )
    assert client.get(BASE + "/flags/new_checkout").json() == before
    with (
        pytest.raises(sqlite3.IntegrityError),
        service.database.connect(write=True) as conn,
    ):
        conn.execute(
            "INSERT INTO flags VALUES "
            "('duplicate','p1','development','new_checkout','',0,0,1,'now','now')"
        )
    with (
        pytest.raises(sqlite3.IntegrityError),
        service.database.connect(write=True) as conn,
    ):
        service._record(conn, before["flag"], None, config_of(before["flag"]))
    for sql in [
        "UPDATE flags SET environment='production' WHERE id='f1'",
        "UPDATE flags SET key='Bad-Key' WHERE id='f1'",
        "UPDATE flags SET enabled=2 WHERE id='f1'",
        "UPDATE flags SET rollout_percent=0.5 WHERE id='f1'",
        "UPDATE flags SET rollout_percent=101 WHERE id='f1'",
        "UPDATE flags SET revision=0 WHERE id='f1'",
    ]:
        with (
            pytest.raises(sqlite3.IntegrityError),
            service.database.connect(write=True) as conn,
        ):
            conn.execute(sql)


def test_persistence_and_seed_idempotence(client, app, db_path):
    seeded(app)
    detail = client.get(BASE + "/flags/new_checkout").json()
    changed = client.put(
        BASE + "/flags/new_checkout", json=update_body(detail, enabled=False)
    ).json()
    outcome = evaluate(client).json()
    app.state.flags.seed()
    with TestClient(create_app(db_path), base_url=ORIGIN, headers=HEADERS) as reopened:
        reopened.app.state.flags.seed()
        assert reopened.get(BASE + "/flags/new_checkout").json() == changed
        assert evaluate(reopened).json() == outcome


def test_seed_requires_empty_project_database(client, app):
    client.post("/api/projects", json={"name": "Existing", "description": ""})
    with pytest.raises(ValueError, match="empty"):
        app.state.flags.seed()
    assert len(client.get("/api/projects").json()) == 1


def test_seed_history_failure_is_atomic(client, app):
    with app.state.flags.database.connect(write=True) as conn:
        conn.execute(
            "CREATE TRIGGER fail_seed BEFORE INSERT ON history "
            "WHEN NEW.flag_id='f2' BEGIN SELECT RAISE(ABORT,'injected failure'); END"
        )
    with pytest.raises(sqlite3.IntegrityError):
        app.state.flags.seed()
    assert client.get("/api/projects").json() == []
    with app.state.flags.database.connect() as conn:
        assert conn.execute("SELECT count(*) FROM flags").fetchone()[0] == 0
        assert conn.execute("SELECT count(*) FROM history").fetchone()[0] == 0
