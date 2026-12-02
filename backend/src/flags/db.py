"""Connection ownership, schema validation, and transactional SQLite access."""

import os
import sqlite3
import stat
from collections.abc import Iterator
from contextlib import closing, contextmanager
from pathlib import Path

APPLICATION_ID = 0x50313039
SCHEMA_VERSION = 1
OWNER = "project100-flags"
MAX_FLAGS = 200
MAX_HISTORY = 500
SCHEMA = [
    "CREATE TABLE metadata (key TEXT PRIMARY KEY,value TEXT NOT NULL)",
    """CREATE TABLE projects (id TEXT PRIMARY KEY,
        name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 80),
        description TEXT NOT NULL CHECK(length(description)<=240),
        created_at TEXT NOT NULL)""",
    """CREATE TABLE flags (id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id),
        environment TEXT NOT NULL CHECK(environment IN ('development','staging')),
        key TEXT NOT NULL CHECK(length(key) BETWEEN 1 AND 64
            AND key GLOB '[a-z]*' AND key NOT GLOB '*[^a-z0-9_]*'),
        description TEXT NOT NULL CHECK(length(description)<=1000),
        enabled INTEGER NOT NULL CHECK(typeof(enabled)='integer' AND enabled IN (0,1)),
        rollout_percent INTEGER NOT NULL CHECK(typeof(rollout_percent)='integer'
            AND rollout_percent BETWEEN 0 AND 100),
        revision INTEGER NOT NULL CHECK(typeof(revision)='integer'
            AND revision BETWEEN 1 AND 500),
        created_at TEXT NOT NULL,updated_at TEXT NOT NULL,
        UNIQUE(project_id,environment,key),UNIQUE(project_id,environment,id))""",
    """CREATE TABLE history (id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,environment TEXT NOT NULL,flag_id TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK(typeof(revision)='integer'
            AND revision BETWEEN 1 AND 500),
        operation TEXT NOT NULL CHECK(operation IN ('created','updated')),
        previous_json TEXT CHECK(previous_json IS NULL OR json_valid(previous_json)),
        current_json TEXT NOT NULL CHECK(json_valid(current_json)),
        created_at TEXT NOT NULL,
        UNIQUE(flag_id,revision),
        FOREIGN KEY(project_id,environment,flag_id)
            REFERENCES flags(project_id,environment,id),
        CHECK((operation='created' AND revision=1 AND previous_json IS NULL)
           OR (operation='updated' AND revision>1 AND previous_json IS NOT NULL)))""",
    """CREATE TRIGGER flag_limit BEFORE INSERT ON flags
        WHEN (SELECT count(*) FROM flags WHERE project_id=NEW.project_id
            AND environment=NEW.environment)>=200
        BEGIN SELECT RAISE(ABORT,'Environment flag limit reached'); END""",
    """CREATE TRIGGER history_limit BEFORE INSERT ON history
        WHEN (SELECT count(*) FROM history WHERE flag_id=NEW.flag_id)>=500
        BEGIN SELECT RAISE(ABORT,'Flag history limit reached'); END""",
]


class DatabaseError(ValueError):
    """An unsafe path, foreign database, or unsupported schema was rejected."""


def safe_path(path: Path) -> Path:
    path = path.absolute()
    if path.suffix not in {".db", ".sqlite", ".sqlite3"}:
        raise DatabaseError("Database path must end in .db, .sqlite, or .sqlite3")
    for part in [path, *path.parents]:
        if part.is_symlink():
            raise DatabaseError("Database path cannot contain symbolic links")
    if path.exists():
        info = path.stat()
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise DatabaseError("Database must be a regular file with one link")
    for ending in ["-wal", "-shm", "-journal"]:
        sidecar = path.with_name(path.name + ending)
        if sidecar.is_symlink() or (
            sidecar.exists() and (not sidecar.is_file() or sidecar.stat().st_nlink != 1)
        ):
            raise DatabaseError("Unsafe database sidecar rejected")
    return path


class Database:
    def __init__(self, path: Path):
        self.path = safe_path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        if self.path.exists():
            self._validate_existing()
        else:
            for ending in ["-wal", "-shm", "-journal"]:
                if self.path.with_name(self.path.name + ending).exists():
                    raise DatabaseError("Orphaned database sidecar rejected")
            fd = os.open(self.path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
            os.close(fd)
            with self._connection() as conn:
                conn.execute("BEGIN IMMEDIATE")
                for statement in SCHEMA:
                    conn.execute(statement)
                conn.execute(f"PRAGMA application_id={APPLICATION_ID}")
                conn.execute(f"PRAGMA user_version={SCHEMA_VERSION}")
                conn.execute("INSERT INTO metadata VALUES (?, ?)", ("owner", OWNER))
                conn.commit()
        info = self.path.stat()
        self.identity = (info.st_dev, info.st_ino)

    def _validate_existing(self) -> None:
        try:
            with closing(
                sqlite3.connect(self.path.as_uri() + "?mode=ro&immutable=1", uri=True)
            ) as conn:
                app_id = conn.execute("PRAGMA application_id").fetchone()[0]
                version = conn.execute("PRAGMA user_version").fetchone()[0]
                if app_id != APPLICATION_ID or version != SCHEMA_VERSION:
                    raise DatabaseError("Existing database is unrelated or unsupported")
                owner = conn.execute(
                    "SELECT value FROM metadata WHERE key=?", ("owner",)
                ).fetchone()
                if owner != (OWNER,):
                    raise DatabaseError("Database ownership marker does not match")
                expected = {"metadata", "projects", "flags", "history"}
                actual = {
                    row[0]
                    for row in conn.execute(
                        "SELECT name FROM sqlite_master WHERE type='table'"
                    )
                }
                if actual != expected:
                    raise DatabaseError(
                        "Database schema does not match the application"
                    )
                required = {
                    "projects": "id,name,description,created_at",
                    "flags": (
                        "id,project_id,environment,key,description,enabled,"
                        "rollout_percent,revision,created_at,updated_at"
                    ),
                    "history": (
                        "id,project_id,environment,flag_id,revision,operation,"
                        "previous_json,current_json,created_at"
                    ),
                }
                for table, columns in required.items():
                    conn.execute(f"SELECT {columns} FROM {table} LIMIT 0")
        except sqlite3.DatabaseError as exc:
            raise DatabaseError("Existing file is not a valid owned database") from exc

    @contextmanager
    def _connection(self) -> Iterator[sqlite3.Connection]:
        conn = sqlite3.connect(
            self.path.as_uri() + "?mode=rw", uri=True, timeout=10, isolation_level=None
        )
        try:
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA foreign_keys=ON")
            yield conn
        finally:
            conn.close()

    @contextmanager
    def connect(self, *, write: bool = False) -> Iterator[sqlite3.Connection]:
        safe_path(self.path)
        info = self.path.stat()
        if (info.st_dev, info.st_ino) != self.identity:
            raise DatabaseError("Database file was replaced; restart after inspection")
        with self._connection() as conn:
            conn.execute("BEGIN IMMEDIATE" if write else "BEGIN")
            try:
                yield conn
                conn.commit()
            except BaseException:
                conn.rollback()
                raise
