"""Verify the installed wheel over real HTTP, including a persisted restart."""

import json
import os
import socket
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
import venv
from pathlib import Path


def main():
    root = Path(__file__).resolve().parents[1]
    qa = root / ".qa"
    qa.mkdir(exist_ok=True)
    wheels = list((root / "backend" / "dist").glob("*.whl"))
    assert len(wheels) == 1, "Expected one wheel"
    with tempfile.TemporaryDirectory(prefix="wheel-", dir=qa) as folder:
        temporary = Path(folder)
        environment = temporary / "environment"
        venv.EnvBuilder(with_pip=True).create(environment)
        python = environment / "bin" / "python"
        subprocess.run(
            [
                str(python),
                "-m",
                "pip",
                "--disable-pip-version-check",
                "install",
                "--constraint",
                str(root / "backend/requirements-dev.txt"),
                str(wheels[0]),
            ],
            check=True,
            cwd=temporary,
        )
        subprocess.run(
            [
                str(python),
                "-I",
                "-c",
                "import flags,pathlib,sys; "
                "p=pathlib.Path(flags.__file__).resolve(); "
                "assert 'site-packages' in p.parts; "
                "assert p.is_relative_to(pathlib.Path(sys.prefix)); "
                "print('PASS: installed import outside source tree')",
            ],
            check=True,
            cwd=temporary,
        )
        subprocess.run([str(python), "-m", "pip", "check"], check=True, cwd=temporary)
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            port = probe.getsockname()[1]
        base = f"http://127.0.0.1:{port}"

        def request(path, payload=None, method=None, extra_headers=None):
            headers = {
                "Origin": base,
                "X-Requested-With": "Project100",
                **(extra_headers or {}),
            }
            if payload is not None:
                headers["Content-Type"] = "application/json"
            req = urllib.request.Request(
                base + path,
                data=json.dumps(payload).encode() if payload is not None else None,
                headers=headers,
                method=method,
            )
            with urllib.request.urlopen(req, timeout=5) as response:
                return None if response.status == 204 else json.load(response)

        def start():
            process = subprocess.Popen(
                [
                    str(python),
                    "-I",
                    "-m",
                    "flags",
                    "--db",
                    str(temporary / "probe.sqlite"),
                    "--port",
                    str(port),
                    "--seed",
                ],
                cwd=temporary,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            for _ in range(100):
                if process.poll() is not None:
                    raise RuntimeError("Installed server failed to start")
                try:
                    request("/api/health")
                    return process
                except (urllib.error.URLError, TimeoutError):
                    time.sleep(0.05)
            process.terminate()
            process.wait(timeout=10)
            raise RuntimeError("Installed server not ready")

        def rejected(path, payload, status, method):
            try:
                request(path, payload, method=method)
            except urllib.error.HTTPError as error:
                with error:
                    assert error.code == status
                    return json.load(error)
            raise AssertionError("Expected guarded request to fail")

        cases = [
            ("p1", "development", "new_checkout", subject)
            for subject in ["SYN-00135", "SYN-02307", "SYN-07275", "SYN-03273"]
        ] + [
            ("p1", "development", "new_checkout", "SYN-ALPHA"),
            ("p1", "staging", "new_checkout", "SYN-ALPHA"),
            ("p2", "development", "new_checkout", "SYN-ALPHA"),
        ]
        code = (
            "import flags,json,pathlib; from flags.evaluation import bucket_for; "
            "assert 'site-packages' in pathlib.Path(flags.__file__).resolve().parts; "
            f"cases={cases!r}; print(json.dumps([bucket_for(*case) for case in cases]))"
        )
        for seed in ["1", "8675309"]:
            child_environment = os.environ.copy()
            child_environment.pop("PYTHONPATH", None)
            child_environment.pop("PYTHONHOME", None)
            child_environment["PYTHONHASHSEED"] = seed
            output = subprocess.check_output(
                [str(python), "-c", code],
                cwd=temporary,
                env=child_environment,
                text=True,
            )
            assert json.loads(output) == [0, 4999, 5000, 9999, 2677, 2266, 3043]
        print("PASS: installed buckets across separate processes and hash seeds")

        process = start()
        try:
            base_flags = "/api/projects/p1/environments/development"
            for subject, expected_bucket, result in [
                ("SYN-02307", 4999, True),
                ("SYN-07275", 5000, False),
            ]:
                evaluation = request(
                    base_flags + "/evaluate",
                    {"flag_key": "new_checkout", "subject_id": subject},
                )
                assert evaluation["bucket"] == expected_bucket
                assert (
                    evaluation["result"] is result and evaluation["threshold"] == 5000
                )
            missing = request(
                base_flags + "/evaluate",
                {"flag_key": "missing_flag", "subject_id": "SYN-ALPHA"},
            )
            assert missing["result"] is False and missing["reason"] == "missing"
            assert missing["revision"] is None and missing["threshold"] is None
            project = request(
                "/api/projects",
                {
                    "name": "Installed synthetic project",
                    "description": "Package fixture",
                },
            )
            scope = "/api/projects/" + project["id"] + "/environments/development"
            body = {
                "key": "new_checkout",
                "description": "Fictional installed flag",
                "enabled": True,
                "rollout_percent": 100,
            }
            created = request(scope + "/flags", body)
            flag_path = scope + "/flags/new_checkout"
            assert created["flag"]["revision"] == len(created["history"]) == 1
            configuration = {
                key: body[key] for key in ["description", "enabled", "rollout_percent"]
            }
            assert (
                request(
                    flag_path, {**configuration, "expected_revision": 1}, method="PUT"
                )
                == created
            )
            before = request(
                scope + "/evaluate",
                {"flag_key": "new_checkout", "subject_id": "SYN-ALPHA"},
            )
            assert before["result"] is True and before["reason"] == "full_rollout"
            changed = request(
                flag_path,
                {**configuration, "enabled": False, "expected_revision": 1},
                method="PUT",
            )
            assert changed["flag"]["revision"] == len(changed["history"]) == 2
            assert changed["history"][-1]["previous"] == configuration
            assert changed["history"][-1]["current"] == {
                **configuration,
                "enabled": False,
            }
            assert (
                rejected(
                    flag_path, {**configuration, "expected_revision": 1}, 409, "PUT"
                )["latest"]
                == changed
            )
            assert rejected(scope + "/flags", body, 409, "POST")["latest"] == changed
            after = request(
                scope + "/evaluate",
                {"flag_key": "new_checkout", "subject_id": "SYN-ALPHA"},
            )
            assert after["bucket"] == before["bucket"] and after["reason"] == "disabled"
            assert after["result"] is False
            staging = scope.replace("/development", "/staging")
            request(staging + "/flags", {**body, "rollout_percent": 0})
            zero = request(
                staging + "/evaluate",
                {"flag_key": "new_checkout", "subject_id": "SYN-ALPHA"},
            )
            assert zero["result"] is False and zero["reason"] == "zero_rollout"
            assert request(flag_path) == changed
        finally:
            process.terminate()
            process.wait(timeout=10)
        process = start()
        try:
            assert request(flag_path) == changed
            assert len(request("/api/projects")) == 3
            assert (
                request(
                    scope + "/evaluate",
                    {"flag_key": "new_checkout", "subject_id": "SYN-ALPHA"},
                )
                == after
            )
            assert (
                request(
                    staging + "/evaluate",
                    {"flag_key": "new_checkout", "subject_id": "SYN-ALPHA"},
                )
                == zero
            )
            restored = request(
                flag_path, {**configuration, "expected_revision": 2}, method="PUT"
            )
            assert restored["flag"]["revision"] == len(restored["history"]) == 3
            assert (
                request(
                    scope + "/evaluate",
                    {"flag_key": "new_checkout", "subject_id": "SYN-ALPHA"},
                )["result"]
                is True
            )
        finally:
            process.terminate()
            process.wait(timeout=10)
    print(
        "PASS: installed wheel, real scoped flag configuration/history, "
        "guarded conflicts, deterministic safe evaluations and persisted restart"
    )


if __name__ == "__main__":
    main()
