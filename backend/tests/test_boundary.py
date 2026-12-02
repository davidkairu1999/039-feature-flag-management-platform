import pytest
from fastapi.testclient import TestClient

from flags import create_app
from flags.app import checked_origins

from .conftest import ORIGIN


@pytest.mark.parametrize(
    "headers,status",
    [
        ({}, 403),
        ({"Origin": ORIGIN}, 403),
        ({"X-Requested-With": "Project100"}, 403),
        ({"Origin": "https://evil.example", "X-Requested-With": "Project100"}, 403),
        ({"Origin": "null", "X-Requested-With": "Project100"}, 403),
        ({"Origin": ORIGIN + "/", "X-Requested-With": "Project100"}, 403),
        ({"Origin": ORIGIN, "X-Requested-With": "wrong"}, 403),
        ({"Origin": ORIGIN, "X-Requested-With": "Project100"}, 201),
        ({"Origin": "http://127.0.0.1:5039", "X-Requested-With": "Project100"}, 201),
    ],
)
def test_mutation_boundary(app, project_data, headers, status):
    with TestClient(app, base_url=ORIGIN) as client:
        assert (
            client.post("/api/projects", json=project_data, headers=headers).status_code
            == status
        )


@pytest.mark.parametrize(
    "host",
    [
        "evil.example",
        "localhost:8039",
        "127.0.0.1.evil:8039",
        "127.0.0.1:80",
        "127.0.0.1:8039@evil.example",
        "[::1]:8039",
    ],
)
def test_host_rebinding_rejection(client, host):
    assert client.get("/api/health", headers={"Host": host}).status_code == 400


def test_non_json_and_duplicate_headers(client, project_data):
    assert (
        client.post(
            "/api/projects", content="data", headers={"Content-Type": "text/plain"}
        ).status_code
        == 415
    )
    assert (
        client.post(
            "/api/projects",
            json=project_data,
            headers=[("Origin", ORIGIN), ("Origin", ORIGIN)],
        ).status_code
        == 403
    )
    assert (
        client.get(
            "/api/health",
            headers=[("Host", "127.0.0.1:8039"), ("Host", "evil.example")],
        ).status_code
        == 400
    )
    response = client.options(
        "/api/projects",
        headers={
            "Origin": "https://evil.example",
            "Access-Control-Request-Method": "POST",
        },
    )
    assert "access-control-allow-origin" not in response.headers
    assert client.get("/api/health").headers["cache-control"] == "no-store"


@pytest.mark.parametrize(
    "origin",
    [
        "http://127.0.0.1:0",
        "http://127.0.0.1:65536",
        "https://127.0.0.1:8039",
        "http://localhost:8039",
        "http://127.0.0.1:8039/",
        "http://127.0.0.1:8039@evil.example",
        "http://[::1]:8039",
    ],
)
def test_invalid_origin_configuration(origin):
    with pytest.raises(ValueError):
        checked_origins((origin,))


def test_empty_origins():
    with pytest.raises(ValueError):
        checked_origins(())


def test_custom_origin_and_static_frontend(tmp_path, db_path):
    frontend = tmp_path / "frontend"
    frontend.mkdir()
    (frontend / "index.html").write_text("<h1>Flags</h1>")
    custom = "http://127.0.0.1:8888"
    with TestClient(
        create_app(db_path, frontend, allowed_origins=(custom,)), base_url=custom
    ) as client:
        assert client.get("/").text == "<h1>Flags</h1>"
        assert client.get("/api/health").status_code == 200
        assert client.get("/../flags.sqlite3").status_code == 404
    (frontend / "index.html").unlink()
    with pytest.raises(ValueError, match="index.html"):
        create_app(db_path, frontend)
