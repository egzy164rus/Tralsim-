"""Снимок собранной сцены: ждём window.__ready, ставим камеру и снимаем один кадр.

Запуск: python3 scripts/shot_ready.py out/shot.png [url] [x,z,height]
Полезно для проверки карты (земля, опоры КС, дороги) без интерактива.
"""
import sys, json
from playwright.sync_api import sync_playwright

out = sys.argv[1] if len(sys.argv) > 1 else "out/shot.png"
url = sys.argv[2] if len(sys.argv) > 2 else "http://127.0.0.1:8000/index.html?lite=1&debug=1"
place = sys.argv[3] if len(sys.argv) > 3 else ""

with sync_playwright() as p:
    b = p.chromium.launch(args=["--use-gl=angle", "--use-angle=swiftshader",
                                "--enable-unsafe-swiftshader", "--no-sandbox"])
    pg = b.new_page(viewport={"width": 1100, "height": 700})
    logs = []
    pg.on("console", lambda m: logs.append(m.type + ": " + m.text[:160]))
    pg.on("pageerror", lambda e: logs.append("PAGEERROR: " + str(e)[:160]))
    pg.goto(url, wait_until="load", timeout=180000)
    pg.wait_for_function("window.__ready === true || !!window.__lastErr", timeout=1500000)
    err = pg.evaluate("window.__lastErr || null")
    print("ready, err =", err, flush=True)
    if place:
        x, z, h = [float(v) for v in place.split(",")]
        pg.evaluate("""([x, z, h]) => {
          const cam = window.__camera;
          cam.position.set(x, h, z + 0.1);
          cam.up.set(0, 0, -1);
          cam.lookAt(x, 0, z);
          cam.updateProjectionMatrix();
        }""", [x, z, h])
    pg.wait_for_timeout(3000)
    pg.screenshot(path=out, timeout=600000)
    print("saved", out, flush=True)
    print("\n".join(l for l in logs if 'район' in l or 'рельеф' in l or 'PAGEERROR' in l)[:1500], flush=True)
    b.close()
