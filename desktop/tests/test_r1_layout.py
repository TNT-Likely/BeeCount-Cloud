from pathlib import Path

from desktop.scripts.verify_r1_layout import REQUIRED_FILES, verify_layout

REPO_ROOT = Path(__file__).resolve().parents[2]


def test_r1_required_files_exist():
    missing = [relative for relative in REQUIRED_FILES if not (REPO_ROOT / relative).is_file()]
    assert not missing, f"missing R1 files: {missing}"


def test_r1_python_sources_compile():
    errors = verify_layout(REPO_ROOT)
    assert not errors, "R1 layout verification failed:\n" + "\n".join(errors)
