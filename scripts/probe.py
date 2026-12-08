import asyncio, json, sys
from playwright.async_api import async_playwright

URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8080/index.html"

JS = """() => {
  const out = [];
  const S = window.__scene;
  if (!S) return 'no scene';
  S.traverse(o => {
    if (!o.geometry) return;
    const g = o.geometry;
    if (!o.__bs) { g.computeBoundingSphere(); o.__bs = g.boundingSphere; }
    const bs = g.boundingSphere;
    const p = g.attributes.position;
    if (!p) return;
    let nan = 0;
    for (let i = 0; i < p.count * 3; i++) if (!isFinite(p.array[i])) nan++;
    out.push({ name: (o.name || o.type), parent: o.parent ? o.parent.name : '',
               verts: p.count, r: bs ? +bs.radius.toFixed(1) : -1,
               c: bs ? [Math.round(bs.center.x), Math.round(bs.center.y), Math.round(bs.center.z)] : null,
               nan });
  });
  out.sort((a, b) => b.r - a.r);
  const big = out.filter(o => o.r > 5000);
  const roads = out.filter(o => o.parent === 'roads' || o.parent === 'walk' || o.parent === 'curb');
  return {bigCount: big.length, big: big.slice(0, 12), roads: roads.slice(0, 12), total: out.length};
}"""

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(args=["--use-gl=angle", "--use-angle=swiftshader",
                                         "--enable-unsafe-swiftshader"])
        pg = await b.new_page(viewport={"width": 1200, "height": 760})
        logs = []
        pg.on("console", lambda m: logs.append(m.type + ": " + m.text))
        pg.on("pageerror", lambda e: logs.append("PAGEERROR: " + str(e)))
        await pg.goto(URL, wait_until="load")
        try:
            await pg.wait_for_function("window.__ready === true", timeout=240000)
        except Exception as e:
            print("wait failed", e)
        res = await pg.evaluate(JS)
        print(json.dumps(res, ensure_ascii=False, indent=1)[:4000])
        print("--- logs")
        for l in logs[:40]:
            print(l[:300])
        await b.close()

asyncio.run(main())
