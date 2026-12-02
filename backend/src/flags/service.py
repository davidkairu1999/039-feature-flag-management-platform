"""Scoped flag configuration, immutable snapshots, and deterministic evaluation."""

import json
from datetime import UTC, datetime
from uuid import uuid4

from .db import MAX_FLAGS, MAX_HISTORY, Database
from .evaluation import ALGORITHM, bucket_for
from .models import EvaluationInput, FlagInput, FlagUpdate, ProjectInput

ENVIRONMENTS = [
    {"id": "development", "name": "Development"},
    {"id": "staging", "name": "Staging"},
]
CONFIG_FIELDS = ("description", "enabled", "rollout_percent")


class MissingResource(Exception):
    pass


class Conflict(Exception):
    def __init__(self, message, latest):
        self.latest = latest
        super().__init__(message)


def now():
    return datetime.now(UTC).isoformat(timespec="microseconds").replace("+00:00", "Z")


def config_of(flag):
    return {field: flag[field] for field in CONFIG_FIELDS}


def flag_row(row):
    result = dict(row)
    result["enabled"] = bool(result["enabled"])
    return result


class Flags:
    def __init__(self, database: Database):
        self.database = database

    @staticmethod
    def _project(conn, project_id):
        row = conn.execute(
            "SELECT * FROM projects WHERE id=?", (project_id,)
        ).fetchone()
        if row is None:
            raise MissingResource("Project not found")
        return dict(row)

    @staticmethod
    def _find(conn, project_id, environment, key):
        row = conn.execute(
            "SELECT * FROM flags WHERE project_id=? AND environment=? AND key=?",
            (project_id, environment, key),
        ).fetchone()
        return flag_row(row) if row is not None else None

    def _flag(self, conn, project_id, environment, key):
        self._project(conn, project_id)
        flag = self._find(conn, project_id, environment, key)
        if flag is None:
            raise MissingResource("Flag not found in this project and environment")
        return flag

    @staticmethod
    def _detail(conn, flag):
        history = []
        for row in conn.execute(
            "SELECT * FROM history WHERE project_id=? AND environment=? AND flag_id=? "
            "ORDER BY revision ASC,id ASC",
            (flag["project_id"], flag["environment"], flag["id"]),
        ):
            event = dict(row)
            previous = event.pop("previous_json")
            event["previous"] = json.loads(previous) if previous is not None else None
            event["current"] = json.loads(event.pop("current_json"))
            history.append(event)
        return {"flag": flag, "history": history}

    @staticmethod
    def _record(conn, flag, previous, current, event_id=None):
        conn.execute(
            "INSERT INTO history VALUES (?,?,?,?,?,?,?,?,?)",
            (
                event_id or uuid4().hex,
                flag["project_id"],
                flag["environment"],
                flag["id"],
                flag["revision"],
                "created" if previous is None else "updated",
                None if previous is None else json.dumps(previous),
                json.dumps(current),
                flag["updated_at"],
            ),
        )

    def projects(self):
        with self.database.connect() as conn:
            return sorted(
                (dict(row) for row in conn.execute("SELECT * FROM projects")),
                key=lambda row: (row["name"].casefold(), row["id"]),
            )

    def create_project(self, data: ProjectInput):
        with self.database.connect(write=True) as conn:
            identifier = uuid4().hex
            conn.execute(
                "INSERT INTO projects VALUES (?,?,?,?)",
                (identifier, data.name, data.description, now()),
            )
            return self._project(conn, identifier)

    def flags(self, project_id, environment, q=""):
        with self.database.connect() as conn:
            self._project(conn, project_id)
            query = q.strip().casefold()
            return [
                flag_row(row)
                for row in conn.execute(
                    "SELECT * FROM flags WHERE project_id=? AND environment=? "
                    "ORDER BY key ASC,id ASC",
                    (project_id, environment),
                )
                if query in row["key"].casefold()
                or query in row["description"].casefold()
            ]

    def detail(self, project_id, environment, key):
        with self.database.connect() as conn:
            return self._detail(conn, self._flag(conn, project_id, environment, key))

    def create_flag(self, project_id, environment, data: FlagInput):
        with self.database.connect(write=True) as conn:
            self._project(conn, project_id)
            existing = self._find(conn, project_id, environment, data.key)
            if existing is not None:
                raise Conflict(
                    "Flag key already exists in this project and environment",
                    self._detail(conn, existing),
                )
            if (
                conn.execute(
                    "SELECT count(*) FROM flags WHERE project_id=? AND environment=?",
                    (project_id, environment),
                ).fetchone()[0]
                >= MAX_FLAGS
            ):
                raise ValueError("An environment can contain at most 200 flags")
            identifier, timestamp = uuid4().hex, now()
            conn.execute(
                "INSERT INTO flags VALUES (?,?,?,?,?,?,?,?,?,?)",
                (
                    identifier,
                    project_id,
                    environment,
                    data.key,
                    data.description,
                    int(data.enabled),
                    data.rollout_percent,
                    1,
                    timestamp,
                    timestamp,
                ),
            )
            flag = self._flag(conn, project_id, environment, data.key)
            self._record(conn, flag, None, config_of(flag))
            return self._detail(conn, flag)

    def update_flag(self, project_id, environment, key, data: FlagUpdate):
        with self.database.connect(write=True) as conn:
            flag = self._flag(conn, project_id, environment, key)
            if flag["revision"] != data.expected_revision:
                raise Conflict(
                    "Flag changed in another client; review the latest revision",
                    self._detail(conn, flag),
                )
            previous = config_of(flag)
            current = {field: getattr(data, field) for field in CONFIG_FIELDS}
            if previous == current:
                return self._detail(conn, flag)
            count = conn.execute(
                "SELECT count(*) FROM history WHERE flag_id=? AND "
                "project_id=? AND environment=?",
                (flag["id"], project_id, environment),
            ).fetchone()[0]
            if flag["revision"] >= MAX_HISTORY or count >= MAX_HISTORY:
                raise ValueError("A flag can contain at most 500 history events")
            conn.execute(
                "UPDATE flags SET "
                "description=?,enabled=?,rollout_percent=?,revision=revision+1,"
                "updated_at=? WHERE project_id=? AND environment=? AND key=?",
                (
                    data.description,
                    int(data.enabled),
                    data.rollout_percent,
                    now(),
                    project_id,
                    environment,
                    key,
                ),
            )
            flag = self._flag(conn, project_id, environment, key)
            self._record(conn, flag, previous, current)
            return self._detail(conn, flag)

    def evaluate(self, project_id, environment, data: EvaluationInput):
        with self.database.connect() as conn:
            self._project(conn, project_id)
            flag = self._find(conn, project_id, environment, data.flag_key)
            bucket = bucket_for(project_id, environment, data.flag_key, data.subject_id)
            result = {
                "project_id": project_id,
                "environment": environment,
                "flag_key": data.flag_key,
                "subject_id": data.subject_id,
                "result": False,
                "reason": "missing",
                "enabled": None,
                "rollout_percent": None,
                "revision": None,
                "bucket": bucket,
                "threshold": None,
                "algorithm": ALGORITHM,
            }
            if flag is None:
                return result
            percent = flag["rollout_percent"]
            enabled = flag["enabled"]
            result.update(
                enabled=enabled,
                rollout_percent=percent,
                revision=flag["revision"],
                threshold=percent * 100,
            )
            if not enabled:
                result["reason"] = "disabled"
            elif percent == 0:
                result["reason"] = "zero_rollout"
            elif percent == 100:
                result.update(result=True, reason="full_rollout")
            else:
                included = bucket < percent * 100
                result.update(
                    result=included, reason="included" if included else "excluded"
                )
            return result

    def seed(self):
        with self.database.connect(write=True) as conn:
            if conn.execute("SELECT 1 FROM metadata WHERE key='seeded'").fetchone():
                return
            if conn.execute("SELECT count(*) FROM projects").fetchone()[0]:
                raise ValueError("Seeding requires an empty project database")
            conn.executemany(
                "INSERT INTO projects VALUES (?,?,?,?)",
                [
                    (
                        "p1",
                        "Demo storefront",
                        "Synthetic shopping interface flags.",
                        "2026-12-01T08:00:00Z",
                    ),
                    (
                        "p2",
                        "Practice workspace",
                        "Fictional workspace demonstration flags.",
                        "2026-12-01T08:00:00Z",
                    ),
                ],
            )
            fixtures = [
                (
                    "f1",
                    "p1",
                    "development",
                    "new_checkout",
                    "Demonstrate a revised fictional checkout screen.",
                    True,
                    50,
                ),
                (
                    "f2",
                    "p1",
                    "development",
                    "compact_navigation",
                    "Try a compact menu in the local demonstration.",
                    False,
                    100,
                ),
                (
                    "f3",
                    "p1",
                    "development",
                    "search_preview",
                    "Keep the sample search preview outside the rollout.",
                    True,
                    0,
                ),
                (
                    "f4",
                    "p1",
                    "staging",
                    "new_checkout",
                    "Evaluate the fictional checkout with a smaller staging rollout.",
                    True,
                    25,
                ),
                (
                    "f5",
                    "p1",
                    "staging",
                    "compact_navigation",
                    "Enable the compact menu for all fictional staging subjects.",
                    True,
                    100,
                ),
                (
                    "f6",
                    "p2",
                    "development",
                    "new_checkout",
                    "Independent flag with the same key in another synthetic project.",
                    True,
                    100,
                ),
                (
                    "f7",
                    "p2",
                    "staging",
                    "export_preview",
                    "Disable a mock export preview while retaining the rollout "
                    "setting.",
                    False,
                    50,
                ),
            ]
            for hour, (
                identifier,
                project_id,
                environment,
                key,
                description,
                enabled,
                percent,
            ) in enumerate(fixtures, start=9):
                timestamp = f"2026-12-01T{hour:02}:00:00Z"
                conn.execute(
                    "INSERT INTO flags VALUES (?,?,?,?,?,?,?,?,?,?)",
                    (
                        identifier,
                        project_id,
                        environment,
                        key,
                        description,
                        0 if identifier == "f4" else int(enabled),
                        0 if identifier == "f4" else percent,
                        1,
                        timestamp,
                        timestamp,
                    ),
                )
                flag = self._flag(conn, project_id, environment, key)
                self._record(
                    conn,
                    flag,
                    None,
                    config_of(flag),
                    event_id=f"{identifier}-history-1",
                )
                if identifier == "f4":
                    previous = config_of(flag)
                    conn.execute(
                        "UPDATE flags SET "
                        "enabled=1,rollout_percent=25,revision=2,"
                        "updated_at='2026-12-01T12:05:00Z' WHERE project_id='p1' "
                        "AND environment='staging' AND id='f4'"
                    )
                    flag = self._flag(conn, project_id, environment, key)
                    self._record(
                        conn, flag, previous, config_of(flag), event_id="f4-history-2"
                    )
            conn.execute("INSERT INTO metadata VALUES ('seeded','1')")
