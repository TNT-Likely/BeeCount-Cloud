# PyInstaller onedir spec for the BeeCount Desktop Cloud sidecar.
# Build this file on each target OS and architecture. The final Desktop bundle
# should provide `alembic.ini`, `alembic/`, and `frontend/apps/web/dist/` under
# the same resource root as the executable.

from pathlib import Path

from PyInstaller.building.build_main import Analysis, PYZ, EXE, COLLECT
from PyInstaller.utils.hooks import collect_data_files, collect_submodules


# SPECPATH points to `desktop/sidecar`, whose parent is the repository root.
project_root = Path(SPECPATH).resolve().parents[1]
entrypoint = project_root / "desktop" / "sidecar" / "entrypoint.py"

a = Analysis(
    [str(entrypoint)],
    pathex=[str(project_root)],
    binaries=[],
    datas=[
        (str(project_root / "alembic.ini"), "."),
        (str(project_root / "alembic"), "alembic"),
        *collect_data_files("src", include_py_files=False),
    ],
    hiddenimports=[
        *collect_submodules("src"),
        *collect_submodules("passlib.handlers"),
        "src.main",
        "src.desktop_runtime.migration",
        "src.desktop_runtime.runtime_paths",
    ],
    hookspath=[str(project_root / "desktop" / "sidecar" / "hooks")],
    hooksconfig={},
    runtime_hooks=[],
    excludes=["pytest", "mypy", "ruff"],
    noarchive=False,
)

pyz = PYZ(a.pure)
exe = EXE(
    pyz,
    a.scripts,
    [],
    [],
    exclude_binaries=True,
    name="beecount-cloud-sidecar",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=True,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    name="beecount-cloud-sidecar",
)
