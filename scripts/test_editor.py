"""Проверка редактора: выбор дома, смена фасада, удаление, рисование дороги."""
import asyncio, json, sys
from playwright.async_api import async_playwright

URL = "http://127.0.0.1:8080/index.html?cam=-1262,220,-136&tgt=-1262,0,-136"

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(args=["--use-gl=angle", "--use-angle=swiftshader",
                                         "--enable-unsafe-swiftshader"])
        pg = await b.new_page(viewport={"width": 1280, "height": 800})
        logs = []
        pg.on("pageerror", lambda e: logs.append("PAGEERROR " + str(e)))
        pg.on("console", lambda m: logs.append(m.type + " " + m.text) if m.type == "error" else None)
        await pg.goto(URL, wait_until="load")
        await pg.wait_for_function("window.__ready === true", timeout=300000)
        await pg.wait_for_timeout(3000)

        # 1. клик по дому в центре экрана
        await pg.mouse.click(640, 420)
        await pg.wait_for_timeout(800)
        sel = await pg.evaluate("() => window.__state.selected")
        info = await pg.inner_text("#selinfo")
        vis = await pg.evaluate("() => getComputedStyle(document.getElementById('selbox')).display")
        print("1) selected =", sel, "| selbox:", vis, "|", info.replace("\n", " / "))

        shots = []
        if sel >= 0:
            # 2. смена фасада
            await pg.select_option("#seltex", "facade_brick_red")
            await pg.wait_for_timeout(2500)
            tx = await pg.evaluate("() => [...window.__state.tex.entries()]")
            tris1 = await pg.evaluate("() => window.__renderer.info.render.triangles")
            print("2) tex override =", tx, "| tris:", tris1)
            await pg.screenshot(path="out/t_tex.png", timeout=240000); shots.append("t_tex.png")

            # 3. удаление дома
            n_before = await pg.evaluate("() => window.__stage_count")
            await pg.click("#seldel")
            await pg.wait_for_timeout(3000)
            dl = await pg.evaluate("() => [...window.__state.deleted]")
            print("3) deleted =", dl)
            await pg.screenshot(path="out/t_del.png", timeout=240000); shots.append("t_del.png")

        # 4. рисование дороги
        await pg.click("#tool-road")
        await pg.fill("#lanes", "4") if False else None
        await pg.evaluate("""() => { const l = document.getElementById('lanes'); l.value = 4;
                              l.dispatchEvent(new Event('input')); }""")
        for (x, y) in [(300, 620), (520, 560), (760, 520), (980, 470)]:
            await pg.mouse.click(x, y)
            await pg.wait_for_timeout(350)
        await pg.mouse.dblclick(980, 470)
        await pg.wait_for_timeout(2500)
        roads = await pg.evaluate("() => window.__state.userRoads")
        print("4) userRoads =", json.dumps(roads)[:200])
        print("   lanes =", await pg.evaluate("() => window.__state.lanes"))
        await pg.screenshot(path="out/t_road.png", timeout=240000); shots.append("t_road.png")

        saved = await pg.evaluate("() => localStorage.getItem('citymap_edits_v1')")
        print("5) localStorage:", (saved or "")[:180])
        print("shots:", shots)
        print("errors:", logs[::-1][:6])
        await b.close()

asyncio.run(main())
