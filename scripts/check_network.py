"""Проверка контактной сети: связность, тупики, разрывы, крутые повороты.

Читает web/map.json + web/map_north.json (со сдвигом, как в merge_quadrants),
строит граф по сегментам троллейбусных проводов и печатает отчёт.

  python3 scripts/check_network.py            # краткий отчёт
  python3 scripts/check_network.py --md release/ПРОВЕРКА_СЕТИ.md
"""
import json, math, sys
from collections import defaultdict, deque

QUANT = 8.0          # узлы графа: склейка вершин в пределах 8 м
BUS_TURN_R = 11.0    # минимальный радиус поворота «длинного» троллейбуса, м


def load():
    main = json.load(open("web/map.json"))
    try:
        extra = json.load(open("web/map_north.json"))
    except FileNotFoundError:
        return main
    lat0, lon0 = main["meta"]["origin"]
    dx = (extra["meta"]["origin"][1] - lon0) * 111320.0 * math.cos(math.radians(lat0))
    dy = (extra["meta"]["origin"][0] - lat0) * 111320.0
    for k in ("trolley", "roads"):
        out = list(main.get(k) or [])
        for it in (extra.get(k) or []):
            item = {"p": [[x + dx, y + dy] for x, y in it["p"]]}
            if "w" in it:
                item["w"] = it["w"]
            out.append(item)
        main[k] = out
    return main


def seg_len(a, b):
    return math.hypot(b[0] - a[0], b[1] - a[1])


def main():
    doc = load()
    segs = [s for s in (doc.get("trolley") or []) if len(s.get("p") or []) >= 2]
    if not segs:
        print("нет данных о контактной сети")
        return

    # ---- граф: узлы = квантованные концы отрезков
    key = lambda p: (round(p[0] / QUANT), round(p[1] / QUANT))
    adj = defaultdict(set)
    node_xy = {}
    total = 0.0
    per_poly = []
    for s in segs:
        p = s["p"]
        L = sum(seg_len(p[i], p[i + 1]) for i in range(len(p) - 1))
        total += L
        per_poly.append(L)
        for i in range(len(p) - 1):
            a, b = key(p[i]), key(p[i + 1])
            node_xy[a] = p[i]
            node_xy[b] = p[i + 1]
            if a == b:
                continue
            adj[a].add(b)
            adj[b].add(a)

    # ---- связные компоненты
    comp = {}
    comp_len = defaultdict(float)
    for n in adj:
        if n in comp:
            continue
        cid = len(comp_len)
        q = deque([n])
        comp[n] = cid
        while q:
            v = q.popleft()
            for w in adj[v]:
                if w not in comp:
                    comp[w] = cid
                    q.append(w)
    # длина по компонентам
    for s in segs:
        p = s["p"]
        cid = comp.get(key(p[0]))
        if cid is None:
            continue
        comp_len[cid] += sum(seg_len(p[i], p[i + 1]) for i in range(len(p) - 1))

    comps = sorted(comp_len.items(), key=lambda kv: -kv[1])
    main_len = comps[0][1] if comps else 0.0
    small = [c for c in comps if c[1] < 400]

    # ---- тупики (степень 1) и разрывы (степень 1 внутри сети, не на краю карты)
    dead = [n for n in adj if len(adj[n]) == 1]
    xs = [p[0] for p in node_xy.values()]
    ys = [p[1] for p in node_xy.values()]
    mx, my = (min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2
    rad = max(max(xs) - min(xs), max(ys) - min(ys)) / 2
    inner_dead = []
    for n in dead:
        x, y = node_xy[n]
        d = math.hypot(x - mx, y - my)
        if d < rad * 0.94:          # не у края карты
            inner_dead.append((round(x), round(y)))
    inner_dead.sort()

    # ---- разрывы: концы проводов, смотрящие друг на друга (коллинеарные стыки)
    def outward(p, at_end):
        a, b = (p[-2], p[-1]) if at_end else (p[1], p[0])
        L = math.hypot(b[0] - a[0], b[1] - a[1]) or 1.0
        return ((b[0] - a[0]) / L, (b[1] - a[1]) / L)

    ends = []
    for s_ in segs:
        p_ = s_["p"]
        ends.append((p_[0], outward(p_, False)))
        ends.append((p_[-1], outward(p_, True)))
    gaps = []
    for i in range(len(ends)):
        for j in range(i + 1, len(ends)):
            (ax, ay), oa = ends[i]
            (bx, by), ob = ends[j]
            d = math.hypot(ax - bx, ay - by)
            if d < 2.5 or d > 30.0:
                continue
            vx, vy = (bx - ax) / d, (by - ay) / d
            if oa[0] * vx + oa[1] * vy < 0.8:
                continue
            if ob[0] * -vx + ob[1] * -vy < 0.8:
                continue
            gaps.append((round((ax + bx) / 2), round((ay + by) / 2), round(d, 1)))
    gaps = sorted(set(gaps), key=lambda t: t[2])

    # ---- крутые повороты (по углу между соседними звеньями)
    sharp = []
    for s in segs:
        p = s["p"]
        for i in range(1, len(p) - 1):
            a, b, c = p[i - 1], p[i], p[i + 1]
            v1 = (b[0] - a[0], b[1] - a[1])
            v2 = (c[0] - b[0], c[1] - b[1])
            l1, l2 = math.hypot(*v1), math.hypot(*v2)
            if l1 < 0.5 or l2 < 0.5:
                continue
            cos = max(-1.0, min(1.0, (v1[0] * v2[0] + v1[1] * v2[1]) / (l1 * l2)))
            ang = math.degrees(math.acos(cos))
            if ang > 100:
                # радиус по хорде через три точки
                A = 0.5 * math.hypot(c[0] - a[0], c[1] - a[1])
                sin_h = math.sin(math.radians(ang) / 2)
                r = (A / sin_h) if sin_h > 1e-6 else 1e9
                if r < BUS_TURN_R:
                    sharp.append((round(b[0]), round(b[1]), round(ang), round(r, 1)))

    # ---- покрытие дорогами (провод должен идти над проезжей частью)
    roads = []
    for rd in (doc.get("roads") or []):
        p = rd.get("p") or []
        w = rd.get("w") or 6
        for i in range(len(p) - 1):
            roads.append((p[i][0], p[i][1], p[i + 1][0], p[i + 1][1], w))
    if len(roads) > 60000:
        roads = roads[::2]
    off_road = 0
    off_list = []
    for s in segs:
        p = s["p"]
        m = p[len(p) // 2]
        best = 1e9
        bw = 6
        for x1, y1, x2, y2, w in roads:
            if abs(x1 - m[0]) > 60 and abs(x2 - m[0]) > 60:
                continue
            ddx, ddy = x2 - x1, y2 - y1
            L2 = ddx * ddx + ddy * ddy or 1
            t = max(0.0, min(1.0, ((m[0] - x1) * ddx + (m[1] - y1) * ddy) / L2))
            d = math.hypot(m[0] - (x1 + ddx * t), m[1] - (y1 + ddy * t)) - w / 2
            if d < best:
                best = d
                bw = w
        if best > 6.0:
            off_road += 1
            off_list.append((round(m[0]), round(m[1]), round(best, 1)))

    lines = []
    A = lines.append
    A("# Проверка контактной сети\n")
    A("| показатель | значение |\n|---|---|")
    A("| полилиний провода | %d |" % len(segs))
    A("| общая длина сети | %.1f км |" % (total / 1000))
    A("| узлов графа | %d |" % len(adj))
    A("| связных компонент | %d |" % len(comp_len))
    A("| крупнейшая компонента | %.1f км (%.0f%%) |" % (main_len / 1000, 100 * main_len / total if total else 0))
    A("| оторванных кусков < 400 м | %d |" % len(small))
    A("| тупиков всего (степень 1) | %d |" % len(dead))
    A("| тупиков внутри карты | %d |" % len(inner_dead))
    A("| отрезков дальше 6 м от дороги | %d |" % off_road)
    A("| поворотов с радиусом < %.0f м | %d |" % (BUS_TURN_R, len(sharp)))
    A("| разрывов провода (стыки 2,5–30 м) | %d |" % len(gaps))
    A("")
    if small:
        A("## Оторванные куски сети\n")
        for cid, L in small[:20]:
            n0 = next((node_xy[n] for n in comp if comp[n] == cid), None)
            A("- %.0f м у (%.0f, %.0f)" % (L, n0[0], n0[1]) if n0 else "- %.0f м" % L)
        A("")
    if inner_dead:
        A("## Тупики внутри карты (первые 40)\n")
        for x, y in inner_dead[:40]:
            A("- (%.0f, %.0f)" % (x, y))
        A("")
    if gaps:
        A("## Разрывы сети: коллинеарные стыки с зазором (первые 30)\n")
        for x, y, d in gaps[:30]:
            A("- (%.0f, %.0f): зазор %.1f м" % (x, y, d))
        A("")
    if sharp:
        A("## Крутые повороты (радиус < %.0f м, первые 30)\n" % BUS_TURN_R)
        for x, y, ang, r in sharp[:30]:
            A("- (%.0f, %.0f): угол %.0f°, радиус %.1f м" % (x, y, ang, r))
        A("")
    if off_list:
        A("## Провода вдали от дорог (первые 30)\n")
        for x, y, d in off_list[:30]:
            A("- (%.0f, %.0f): %.1f м от края проезжей части" % (x, y, d))
        A("")
    rep = "\n".join(lines)
    print(rep)
    if "--md" in sys.argv:
        dest = sys.argv[sys.argv.index("--md") + 1]
        open(dest, "w").write(rep)
        print("\n→", dest)


if __name__ == "__main__":
    main()
