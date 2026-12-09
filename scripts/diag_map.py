"""Диагностика сцены: снимки сверху в заданных точках + замер пересечений слоёв.

Запуск:
  python3 scripts/diag_map.py out_dir [url] [x,z,radius ...]

Каждая точка — мировые координаты (x, z) и радиус обзора в метрах.
Скрипт ставит камеру сверху, рендерит кадр, снимает счётчики треугольников.
"""
import sys, json, os
from playwright.sync_api import sync_playwright

out_dir = sys.argv[1] if len(sys.argv) > 1 else "out/diag"
url = sys.argv[2] if len(sys.argv) > 2 else "http://127.0.0.1:8000/index.html?lite=1&debug=1"
os.makedirs(out_dir, exist_ok=True)

def parse(spec):
    parts = [float(v) for v in spec.split(",")]
    return parts[0], parts[1], parts[2] if len(parts) > 2 else 250.0

points = [parse(a) for a in sys.argv[3:]] or [(0.0, 0.0, 400.0)]

with sync_playwright() as p:
    b = p.chromium.launch(args=["--use-gl=angle", "--use-angle=swiftshader",
                                "--enable-unsafe-swiftshader", "--no-sandbox"])
    pg = b.new_page(viewport={"width": 1000, "height": 640})
    logs = []
    pg.on("console", lambda m: logs.append(m.type + ": " + m.text[:200]))
    pg.on("pageerror", lambda e: logs.append("PAGEERROR: " + str(e)[:200]))
    pg.goto(url, wait_until="load", timeout=120000)
    try:
        pg.wait_for_function("window.__ready === true", timeout=420000)
    except Exception as e:
        print("не готова:", str(e)[:200], flush=True)
    print("logs:", "\n".join(l for l in logs if 'boot' in l or 'рел' in l or 'ERROR' in l.upper())[:2000], flush=True)

    report = pg.evaluate("""() => {
      const S = window.__scene, G = window.__groups || {};
      const cnt = (g) => g ? g.children.length : 0;
      const out = {groups: {}, tri: {}};
      for (const k of Object.keys(G)) out.groups[k] = cnt(G[k]);
      let tri = 0;
      S.traverse(o => { if (o.isMesh && o.geometry) { const g = o.geometry;
        const n = g.index ? g.index.count / 3 : (g.attributes.position ? g.attributes.position.count / 3 : 0);
        tri += n * (o.isInstancedMesh ? o.count : 1); } });
      out.tri = Math.round(tri);
      out.ground = (G.ground && G.ground.children[0]) ? {
        y: G.ground.children[0].position.y,
        seg: G.ground.children[0].geometry.parameters ? [G.ground.children[0].geometry.parameters.widthSegments] : null,
      } : null;
      return out;
    }""")
    print("report:", json.dumps(report, ensure_ascii=False)[:600], flush=True)

    for i, (x, z, r) in enumerate(points):
        pg.evaluate("""([x, z, r]) => {
          const cam = window.__camera, ctl = window.__controls;
          cam.position.set(x, r * 1.15, z + 1);
          cam.up.set(0, 0, -1);
          cam.lookAt(x, 0, z);
          if (ctl) { ctl.target.set(x, 0, z); }
          cam.updateProjectionMatrix();
        }""", [x, z, r])
        pg.wait_for_timeout(1200)
        path = os.path.join(out_dir, f"top_{i}_{int(x)}_{int(z)}.png")
        pg.screenshot(path=path, timeout=180000)
        print("saved", path, flush=True)
    b.close()
