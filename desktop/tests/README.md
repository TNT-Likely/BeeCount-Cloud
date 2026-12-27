# R1 验证入口

## 目录检查

```bash
python desktop/scripts/verify_r1_layout.py
```

该命令检查 Tauri、Python sidecar 和 smoke harness 的目录契约，并编译 Python 源文件。

## 本地 Cloud smoke test

```bash
python desktop/scripts/smoke_local_cloud.py
```

smoke test 使用临时数据目录，验证 sidecar 启动、Alembic migration、`/healthz`、根页面和重启后的 SQLite 数据目录。测试不会使用用户现有的 Cloud 数据目录。

## pytest

```bash
pytest -q desktop/tests
```

R1 只验证启动链路和资源契约。业务 API 的完整回归继续使用仓库现有 `tests/` 和 frontend 测试。
