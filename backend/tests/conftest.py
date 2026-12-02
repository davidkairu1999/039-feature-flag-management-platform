import pytest
from fastapi.testclient import TestClient

from flags import create_app

ORIGIN = "http://127.0.0.1:8039"
HEADERS = {"Origin": ORIGIN, "X-Requested-With": "Project100"}


@pytest.fixture
def db_path(tmp_path):
    return tmp_path / "flags.sqlite3"


@pytest.fixture
def app(db_path):
    return create_app(db_path)


@pytest.fixture
def client(app):
    with TestClient(app, base_url=ORIGIN, headers=HEADERS) as connection:
        yield connection


@pytest.fixture
def project_data():
    return {"name": "Synthetic project", "description": "Fictional fixture"}
