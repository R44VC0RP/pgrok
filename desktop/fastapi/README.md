# pgrok Desktop Daemon

Local FastAPI backend for the native macOS pgrok app.

Development run:

```bash
cd desktop/fastapi
python3 -m venv .venv
source .venv/bin/activate
pip install -e .
pgrok-desktop-daemon --reload
```
