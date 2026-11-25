"""Pack the OpenRouter relay (relay/) for a Tencent Cloud SCF web function: deploy/relay.zip.

scf_bootstrap must be executable inside the zip (a zip made on Windows usually is not), so the mode is set here.
Also creates deploy/relay-token.txt (a random relay token) once; deploy/ is git-ignored. The token goes into the
function's RELAY_TOKEN and CloudBase's LLM_RELAY_TOKEN, nowhere else.

Usage (from app/): python -I scripts/pack_relay.py
"""
import secrets
import sys
import zipfile
from pathlib import Path

root = Path(__file__).resolve().parent.parent
src = root / "relay"
out_dir = root / "deploy"
out_dir.mkdir(exist_ok=True)
zip_path = out_dir / "relay.zip"

with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as z:
    for name, mode in (("index.mjs", 0o644), ("scf_bootstrap", 0o755)):
        data = (src / name).read_bytes()
        if b"\r\n" in data:
            sys.exit(f"{name} has CRLF line endings; the function would not start")
        info = zipfile.ZipInfo(name)
        info.external_attr = (0o100000 | mode) << 16  # regular file + permissions
        info.compress_type = zipfile.ZIP_DEFLATED
        z.writestr(info, data)

token_path = out_dir / "relay-token.txt"
if not token_path.exists():
    token_path.write_text(secrets.token_urlsafe(32), encoding="utf-8")

print(f"OK {zip_path} ({zip_path.stat().st_size} bytes)")
print(f"token: {token_path} (kept; delete it to make a new one)")
