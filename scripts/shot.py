"""Скриншот 3D-вьюера через headless Chromium (для самопроверки).

Запуск: python3 scripts/shot.py out/shot.png [url] [width] [height] [wait_ms]
"""
import sys
from playwright.sync_api import sync_playwright

out = sys.argv[1] if len(sys.argv) > 1 else "out/shot.png"
url = sys.argv[2] if len(sys.argv) > 2 else "http://127.0.0.1:8000/"
W = int(sys.argv[3]) if len(sys.argv) > 3 else 1400
H = int(sys.argv[4]) if len(sys.argv) > 4 else 860
wait = int(sys.argv[5]) if len(sys.argv) > 5 else 3500

with sync_playwright() as p:
    import os
    exe = p.chromium.executable_path
    kw = {"executable_path": exe} if os.path.exists(exe) else {}
    b = p.chromium.launch(**kw, args=[
        "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
        "--ignore-gpu-blocklist", "--enable-webgl", "--no-sandbox",
    ])
    pg = b.new_page(viewport={"width": W, "height": H}, device_scale_factor=1)
    pg.set_default_timeout(180000)
    logs = []
    pg.on("console", lambda m: logs.append(f"[{m.type}] {m.text}"))
    pg.on("pageerror", lambda e: logs.append(f"[pageerror] {e}"))
    pg.goto(url, wait_until="load", timeout=60000)
    pg.wait_for_timeout(wait)
    pg.screenshot(path=out, timeout=180000)
    for l in logs[:40]:
        print(l)
    b.close()
print("saved", out)
