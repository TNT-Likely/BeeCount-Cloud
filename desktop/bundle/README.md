# BeeCount Desktop bundle staging directory

Release builds replace this directory with the output of
`desktop/scripts/stage_bundle.py`. The checked-in placeholder keeps the Tauri
configuration valid for source-checkout builds. The staged directory contains
the local Web UI, the PyInstaller sidecar, the bundle manifest, and legal
notices.
