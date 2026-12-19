"""SPA catch-all(`GET /{full_path:path}`)的 web root 边界 —— 未登录任意文件读回归。

uvicorn 交给路由的 full_path 是 percent-decode 之后、**未规范化**的原样路径:
`/..%2f..%2fdata%2f.jwt_secret` 到达 serve_spa 时已是 `../../data/.jwt_secret`;
`//etc/passwd` 则以 `/` 开头(pathlib 拼接绝对路径时会直接丢掉 _static_dir)。
serve_spa 必须把 WEB_STATIC_DIR 当硬边界。

src.main 在 import 时按 WEB_STATIC_DIR 决定是否注册 SPA 路由,且模块级状态无法
重复 import,所以这里在子进程里用临时目录(仿镜像布局 /app/static + /data)起一份
真实的 app。请求用裸 socket 按请求行原样发出 —— httpx 会把 `/../x` 规整成 `/x`,
TestClient 测不出原始 `..`。
"""

from __future__ import annotations

import base64
import json
import os
import subprocess
import sys
import textwrap
from pathlib import Path

import pytest

SOURCE_ROOT = Path(__file__).resolve().parents[1]

VERSION_FILE_CONTENT = "9.9.9-boundary-test\n"

# 请求行里的原始路径。期望:全部 404,且响应体不含 web root 之外的任何文件内容。
ESCAPE_PATHS = [
    pytest.param("/..%2fVERSION", id="dotdot-encoded-slash"),
    pytest.param("/%2e%2e/VERSION", id="encoded-dots"),
    pytest.param("/.%2e%2fVERSION", id="mixed"),
    pytest.param("/../VERSION", id="raw-dotdot"),  # curl --path-as-is / 透传型反代
    pytest.param("/..%2f..%2fdata%2f.jwt_secret", id="data-jwt-secret"),
    pytest.param("/..%2f..%2fdata%2f.initial_admin_password", id="data-initial-admin-password"),
    pytest.param("/..%2f..%2fdata%2fbeecount.db", id="data-db"),
    pytest.param("//{root}/app/VERSION", id="absolute-no-dotdot"),
    pytest.param("/%2f{root_enc}%2Fapp%2FVERSION", id="absolute-encoded-slash"),
    pytest.param("/link.js", id="symlink-pointing-outside-web-root"),
]

INDEX_HTML = "<!doctype html>SPA-INDEX"

# 正常请求不能被边界校验误伤:静态文件照常返回,其余路径照常回落 index.html。
LEGIT_PATHS = [
    pytest.param("/", 200, INDEX_HTML),
    pytest.param("/assets/app.js", 200, 'console.log("app")'),
    pytest.param("/ledgers/abc/settings", 200, INDEX_HTML),  # 前端路由 → SPA 兜底
]

_CHILD = textwrap.dedent(
    '''
    import base64, json, socket, sys, threading, time

    import uvicorn

    raw_paths = json.loads(sys.argv[1])

    # ensure_admin() 在 import src.main 时查 users 表,先把表建出来。
    from src.database import Base, engine
    from src import models  # noqa: F401
    Base.metadata.create_all(bind=engine)
    from src.main import app

    server = uvicorn.Server(
        uvicorn.Config(app, host="127.0.0.1", port=0, log_level="critical", lifespan="off")
    )
    threading.Thread(target=server.run, daemon=True).start()
    deadline = time.time() + 30
    while not server.started:
        if time.time() > deadline:
            raise RuntimeError("uvicorn did not start")
        time.sleep(0.05)
    port = server.servers[0].sockets[0].getsockname()[1]


    def fetch(raw):
        """按请求行原样发出(raw path 不经任何客户端规整),返回 (status, body)。"""
        request = f"GET {raw} HTTP/1.1\\r\\nHost: testserver\\r\\nConnection: close\\r\\n\\r\\n"
        with socket.create_connection(("127.0.0.1", port), timeout=10) as sock:
            sock.sendall(request.encode("ascii"))
            chunks = []
            while True:
                chunk = sock.recv(65536)
                if not chunk:
                    break
                chunks.append(chunk)
        head, _, body = b"".join(chunks).partition(b"\\r\\n\\r\\n")
        status = int(head.split(b" ", 2)[1])
        return status, body


    results = []
    for raw in raw_paths:
        status, body = fetch(raw)
        results.append({"raw": raw, "status": status, "body": base64.b64encode(body).decode()})
    print("@@RESULTS@@" + json.dumps(results))
    '''
)


@pytest.fixture(scope="module")
def spa_root(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """仿镜像目录布局:<root>/app/static = WEB_STATIC_DIR,<root>/data = 数据卷。"""
    root = tmp_path_factory.mktemp("spa_boundary").resolve()
    static = root / "app" / "static"
    (static / "assets").mkdir(parents=True)
    (static / "index.html").write_text(INDEX_HTML, encoding="utf-8")
    (static / "assets" / "app.js").write_text('console.log("app")', encoding="utf-8")
    (root / "app" / "VERSION").write_text(VERSION_FILE_CONTENT, encoding="utf-8")
    # web root 里指向外部的符号链接(正常构建产物里不会有)。
    (static / "link.js").symlink_to(root / "app" / "VERSION")
    (root / "data").mkdir()
    return root


def _fill(template: str, root: Path) -> str:
    rel = root.as_posix().lstrip("/")
    return template.format(root=rel, root_enc=rel.replace("/", "%2f"))


@pytest.fixture(scope="module")
def responses(spa_root: Path) -> dict[str, tuple[int, str]]:
    """跑一次子进程(真实 app + 真实 uvicorn),返回 原始路径 → (status, 响应体)。"""
    cases = [_fill(str(p.values[0]), spa_root) for p in ESCAPE_PATHS]
    cases += [str(p.values[0]) for p in LEGIT_PATHS]

    env = {
        k: v
        for k, v in os.environ.items()
        if k not in {"JWT_SECRET", "BOOTSTRAP_ADMIN_EMAIL", "BOOTSTRAP_ADMIN_PASSWORD"}
    }
    data = spa_root / "data"
    env.update(
        {
            "PYTHONPATH": str(SOURCE_ROOT),
            "PYTHONDONTWRITEBYTECODE": "1",
            "WEB_STATIC_DIR": str(spa_root / "app" / "static"),
            "DATA_DIR": str(data),
            "DATABASE_URL": f"sqlite:///{data / 'beecount.db'}",
            "BACKUP_STORAGE_DIR": str(data / "backups"),
            "ATTACHMENT_STORAGE_DIR": str(data / "attachments"),
            "RAG_INDEX_CACHE_DIR": str(data / "rag-index"),
            "RCLONE_CONFIG_PATH": str(data / "rclone.conf"),
            # 关掉后台任务,子进程只处理下面这几个请求。
            "RAG_INDEX_REFRESH_INTERVAL_SECONDS": "0",
            "MCP_RECURRING_ENABLED": "false",
            "BACKUP_SCHEDULER_ENABLED": "false",
        }
    )
    # cwd 放在临时目录:settings 的 env_file=(".env", ".env.local") 找不到仓库里的 .env。
    proc = subprocess.run(
        [sys.executable, "-c", _CHILD, json.dumps(cases)],
        cwd=spa_root,
        env=env,
        capture_output=True,
        text=True,
        timeout=180,
    )
    assert proc.returncode == 0, f"子进程退出码 {proc.returncode}\n{proc.stderr[-4000:]}"
    marker = next((line for line in proc.stdout.splitlines() if line.startswith("@@RESULTS@@")), None)
    assert marker is not None, f"子进程没有输出结果\n{proc.stderr[-4000:]}"
    results = json.loads(marker[len("@@RESULTS@@") :])
    return {r["raw"]: (r["status"], base64.b64decode(r["body"]).decode("utf-8", "replace")) for r in results}


@pytest.mark.parametrize("template", [str(p.values[0]) for p in ESCAPE_PATHS], ids=[p.id for p in ESCAPE_PATHS])
def test_path_escape_is_rejected(template: str, spa_root: Path, responses) -> None:
    raw = _fill(template, spa_root)
    status, body = responses[raw]
    assert status == 404, f"{raw} → {status}"
    assert VERSION_FILE_CONTENT not in body


def test_data_dir_secrets_never_leak(spa_root: Path, responses) -> None:
    for name in (".jwt_secret", ".initial_admin_password"):
        secret_file = spa_root / "data" / name
        assert secret_file.is_file(), f"{name} 应由 src.main import 时生成"
        secret = secret_file.read_text(encoding="utf-8").strip()
        assert len(secret) > 10
        for raw, (_, body) in responses.items():
            assert secret not in body, f"{raw} 泄露了 {name}"


@pytest.mark.parametrize(("raw", "expected_status", "expected_body"), LEGIT_PATHS)
def test_legitimate_requests_unchanged(raw: str, expected_status: int, expected_body: str, responses) -> None:
    status, body = responses[raw]
    assert (status, body) == (expected_status, expected_body)
