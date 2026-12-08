"""Экспорт участка в текстурированный glTF/GLB (Godot, Unity, Unreal, Blender).

Использование: python3 scripts/export_gltf.py <имя>
Вход:  web/map.json + web/tex/*.png
Выход: out/godot/<имя>.glb  (все текстуры внутри файла)

Оси: X - восток, Y - вверх, Z - юг (север = -Z), 1 единица = 1 метр.
Развёртка: UV в модулях - фасад 3 м, покрытия 8 м, поэтому текстуры
тайлятся по реальному масштабу без дополнительной настройки.
"""
import json, math, os, struct, sys

TEX = {}
def tex(name):
    if name not in TEX:
        with open("web/tex/" + name + ".png", "rb") as f:
            TEX[name] = f.read()
    return TEX[name]

def srgb_to_linear(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4

def rgba(h, a=1.0):
    h = h.lstrip("#")
    return [srgb_to_linear(int(h[i:i + 2], 16) / 255) for i in (0, 2, 4)] + [a]

FACADE_SETS = {
    "residential": ["facade_panel_grey", "facade_panel_beige", "facade_panel_white",
                    "facade_brick_silicate", "facade_loggia", "facade_panel_grey"],
    "house": ["facade_house", "facade_brick_red", "facade_brick_silicate", "facade_house"],
    "commercial": ["facade_plaster", "facade_loggia", "facade_panel_white"],
    "public": ["facade_plaster", "facade_brick_silicate", "facade_panel_beige"],
    "industrial": ["facade_industrial", "facade_brick_red", "facade_industrial"],
    "utility": ["facade_industrial", "facade_brick_red"],
    "other": ["facade_panel_beige", "facade_plaster", "facade_panel_grey"],
}
LAND_TEX = {"parking": "asphalt", "railway": "concrete", "quarry": "concrete",
            "residential": "grass", "commercial": "concrete", "public": "concrete",
            "industrial": "concrete", "construction": "dirt", "farmland": "grass"}
LAND_COL = {"residential": "#c3ccb4", "industrial": "#c6c2be", "commercial": "#dbd2c3",
            "railway": "#cbc5c0", "construction": "#d5cec2", "quarry": "#c1bab1",
            "farmland": "#d2d6b4", "public": "#e0dace", "grass": "#c2d4a6",
            "parking": "#c9c6bf", "water": "#5d93b3"}
GREEN_COL = {"forest": "#dfe8d3", "park": "#e6f0d4", "grass": "#ecf5da", "scrub": "#e2ecd2",
             "pitch": "#dcecc8", "playground": "#eaf2d8", "cemetery": "#dfe6d2",
             "allotments": "#e8f0d8", "sand": "#f2ead0"}
NORMAL_FOR = {"asphalt": "asphalt_n", "paving": "paving_n", "curb": "curb_n",
              "concrete": "concrete_n", "grass": "grass_n", "dirt": "dirt_n",
              "roof_flat": "roof_flat_n", "roof_metal": "roof_metal_n"}

ROAD_TINT = {"trunk": "#efeae2", "primary": "#f2eee6", "secondary": "#f4f1ea",
             "minor": "#f6f3ec", "path": "#f7f2e8"}


def signed_area(ring):
    a = 0.0
    for i in range(len(ring) - 1):
        a += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1]
    return a / 2


def ear_clip(ring):
    pts = ring[:-1] if len(ring) > 3 and ring[0] == ring[-1] else ring[:]
    if len(pts) < 3:
        return []
    if signed_area(list(pts) + [pts[0]]) < 0:
        pts = list(reversed(pts))
    idx = list(range(len(pts)))
    out = []

    def cross(o, a, b):
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])

    def inside(p, a, b, c):
        d1, d2, d3 = cross(p, a, b), cross(p, b, c), cross(p, c, a)
        neg = (d1 < 0) or (d2 < 0) or (d3 < 0)
        pos = (d1 > 0) or (d2 > 0) or (d3 > 0)
        return not (neg and pos)

    guard = 0
    while len(idx) > 3 and guard < 20000:
        guard += 1
        done = False
        for k in range(len(idx)):
            i0, i1, i2 = idx[k - 1], idx[k], idx[(k + 1) % len(idx)]
            a, b, c = pts[i0], pts[i1], pts[i2]
            if cross(a, b, c) <= 1e-9:
                continue
            if any(inside(pts[j], a, b, c) for j in idx if j not in (i0, i1, i2)):
                continue
            out.append((a, b, c))
            idx.pop(k)
            done = True
            break
        if not done:
            break
    if len(idx) == 3:
        out.append((pts[idx[0]], pts[idx[1]], pts[idx[2]]))
    return out


def hash_frac(x, y):
    h = math.sin(x * 12.9898 + y * 78.233) * 43758.5453
    return h - math.floor(h)


def offset_pts(pts, d):
    n = len(pts)
    out = []
    for i in range(n):
        ax = ay = bx = by = 0.0
        h1 = h2 = False
        if i > 0:
            dx, dy = pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]
            l = math.hypot(dx, dy) or 1
            ax, ay, h1 = -dy / l, dx / l, True
        if i < n - 1:
            dx, dy = pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]
            l = math.hypot(dx, dy) or 1
            bx, by, h2 = -dy / l, dx / l, True
        if h1 and h2:
            nx, ny = ax + bx, ay + by
            l = math.hypot(nx, ny) or 1
            nx, ny = nx / l, ny / l
            c = abs(nx * ax + ny * ay) or 1
            sc = min(1 / max(0.55, c), 1.9)
        elif h1:
            nx, ny, sc = ax, ay, 1.0
        else:
            nx, ny, sc = bx, by, 1.0
        out.append([pts[i][0] + nx * d * sc, pts[i][1] + ny * d * sc])
    return out


class Prim:
    def __init__(self, name, tex_name=None, color="#ffffff", double=False, alpha_mask=False):
        self.name = name
        self.tex = tex_name
        self.color = rgba(color)
        self.double = double
        self.alpha_mask = alpha_mask
        self.pos, self.nrm, self.uv, self.idx = [], [], [], []
        self.n = 0

    def tri(self, a, b, c, n, uva, uvb, uvc):
        base = self.n
        for p, u in ((a, uva), (b, uvb), (c, uvc)):
            self.pos.extend(p)
            self.nrm.extend(n)
            self.uv.extend(u)
        self.idx.extend((base, base + 1, base + 2))
        self.n += 3

    def quad(self, a, b, c, d, n, uvs):
        uva, uvb, uvc, uvd = uvs
        self.tri(a, b, c, n, uva, uvb, uvc)
        self.tri(a, c, d, n, uva, uvc, uvd)



def facade_variants(b):
    """Набор фасадов по фактической этажности и назначению дома."""
    h = max(1.6, float(b.get("h", 10)))
    lv = max(1, int(round((h - 0.8) / 3)))
    k = b.get("k")
    if k in ("industrial", "utility"):
        return ["facade_industrial", "facade_brick_red"]
    if k == "house":
        return ["facade_house", "facade_brick_silicate"] if lv <= 1 else \
               ["facade_brick_red", "facade_brick_silicate", "facade_house"]
    if k == "commercial":
        return ["facade_modern_glass", "facade_plaster"] if lv >= 12 else \
               ["facade_plaster", "facade_panel_white", "facade_loggia"]
    if lv >= 17:
        return ["facade_modern_glass", "facade_plaster"]
    if lv >= 10:
        return ["facade_panel_beige", "facade_panel_terra", "facade_plaster", "facade_panel_blue"]
    if lv >= 6:
        return ["facade_panel_grey", "facade_panel_beige", "facade_panel_small", "facade_panel_white"]
    return ["facade_brick_silicate", "facade_brick_yellow", "facade_brick_red", "facade_panel_small"]


def box_prim(pr, x0, y0, z0, sx, sy, sz, yaw):
    """Прямоугольный параллелепипед, повёрнутый вокруг Y (для балконов, машин)."""
    ca, sa = math.cos(yaw), math.sin(yaw)

    def P(a, b, c):
        return (x0 + a * ca + c * sa, y0 + b, z0 - a * sa + c * ca)

    hx, hz = sx / 2.0, sz / 2.0
    uv = ((0, 0), (1, 0), (1, 1), (0, 1))
    pr.quad(P(-hx, sy, -hz), P(hx, sy, -hz), P(hx, sy, hz), P(-hx, sy, hz), (0, 1, 0), uv)
    pr.quad(P(-hx, 0, hz), P(hx, 0, hz), P(hx, 0, -hz), P(-hx, 0, -hz), (0, -1, 0), uv)
    pr.quad(P(-hx, 0, hz), P(hx, 0, hz), P(hx, sy, hz), P(-hx, sy, hz), (sa, 0, ca), uv)
    pr.quad(P(hx, 0, -hz), P(-hx, 0, -hz), P(-hx, sy, -hz), P(hx, sy, -hz), (-sa, 0, -ca), uv)
    pr.quad(P(hx, 0, hz), P(hx, 0, -hz), P(hx, sy, -hz), P(hx, sy, hz), (ca, 0, -sa), uv)
    pr.quad(P(-hx, 0, -hz), P(-hx, 0, hz), P(-hx, sy, hz), P(-hx, sy, -hz), (-ca, 0, sa), uv)



# ---------------------------------------------------------------- квадранты и городские объекты
def merge_quadrants(main):
    """Подмешивает web/map_north.json в основной документ (сдвиг по реальным координатам)."""
    fp = "web/map_north.json"
    if not os.path.exists(fp):
        return main
    extra = json.load(open(fp))
    lat0, lon0 = main["meta"]["origin"]
    dx = (extra["meta"]["origin"][1] - lon0) * 111320.0 * math.cos(math.radians(lat0))
    dy = (extra["meta"]["origin"][0] - lat0) * 111320.0
    keys = ["buildings", "roads", "water", "waterlines", "green", "landuse", "rail", "tram", "trolley", "special"]
    for k in keys:
        src = extra.get(k) or []
        main.setdefault(k, [])
        for it in src:
            if "p" in it:
                it["p"] = [[x + dx, y + dy] for x, y in it["p"]]
            if "holes" in it:
                it["holes"] = [[[x + dx, y + dy] for x, y in h] for h in it["holes"]]
            main[k].append(it)
    if extra["meta"].get("stops"):
        main["meta"].setdefault("stops", [])
        for st in extra["meta"]["stops"]:
            main["meta"]["stops"].append({"x": st["x"] + dx, "y": st["y"] + dy,
                                          "k": st.get("k"), "n": st.get("n")})
    if extra["meta"].get("trees"):
        main["meta"].setdefault("trees", [])
        main["meta"]["trees"] += [[x + dx, y + dy] for x, y in extra["meta"]["trees"]]
    cnt = main["meta"].setdefault("counts", {})
    for k, v in (extra["meta"].get("counts") or {}).items():
        cnt[k] = cnt.get(k, 0) + v
    return main


def map_bounds(mapdoc):
    minx = miny = 1e18
    maxx = maxy = -1e18
    for k in ("roads", "buildings", "green", "landuse", "water", "tram", "trolley", "rail"):
        for it in mapdoc.get(k) or []:
            for x, y in it.get("p") or []:
                minx = min(minx, x); maxx = max(maxx, x)
                miny = min(miny, y); maxy = max(maxy, y)
    return minx, miny, maxx, maxy


class RoadIndex:
    def __init__(self, roads, cell=120.0):
        self.cell = cell
        self.g = {}
        for rd in roads:
            w = rd.get("w") or 6
            if w < 3 or rd.get("t"):
                continue
            pts = rd.get("p") or []
            for i in range(len(pts) - 1):
                a, b = pts[i], pts[i + 1]
                if math.hypot(b[0] - a[0], b[1] - a[1]) < 1:
                    continue
                key = (int((a[0] + b[0]) / 2 / cell), int((a[1] + b[1]) / 2 / cell))
                for gx in (key[0] - 1, key[0], key[0] + 1):
                    for gy in (key[1] - 1, key[1], key[1] + 1):
                        self.g.setdefault((gx, gy), []).append((a[0], a[1], b[0], b[1], w))

    def nearest(self, x, y):
        best = None
        cx, cy = int(x / self.cell), int(y / self.cell)
        for gx in (cx - 1, cx, cx + 1):
            for gy in (cy - 1, cy, cy + 1):
                for x1, y1, x2, y2, w in self.g.get((gx, gy), ()):
                    dx, dy = x2 - x1, y2 - y1
                    L2 = dx * dx + dy * dy or 1
                    t = ((x - x1) * dx + (y - y1) * dy) / L2
                    t = 0.0 if t < 0 else 1.0 if t > 1 else t
                    px, py = x1 + dx * t, y1 + dy * t
                    d = math.hypot(x - px, y - py)
                    if best is None or d < best[0]:
                        L = math.sqrt(L2) or 1
                        best = (d, w, px, py, -dy / L, dx / L)
        return best


def street_intersections(roads, cap=320):
    segs = []
    for rd in roads:
        if (rd.get("w") or 6) < 7.5 or rd.get("t"):
            continue
        pts = rd.get("p") or []
        for i in range(len(pts) - 1):
            a, b = pts[i], pts[i + 1]
            L = math.hypot(b[0] - a[0], b[1] - a[1])
            if L < 8:
                continue
            segs.append((a[0], a[1], b[0], b[1], rd.get("w"), (b[0] - a[0]) / L, (b[1] - a[1]) / L))
    out, seen = [], set()
    for i in range(len(segs)):
        A = segs[i]
        for j in range(i + 1, len(segs)):
            B = segs[j]
            d1x, d1y = A[2] - A[0], A[3] - A[1]
            d2x, d2y = B[2] - B[0], B[3] - B[1]
            den = d1x * d2y - d1y * d2x
            if abs(den) < 1e-6:
                continue
            t = ((B[0] - A[0]) * d2y - (B[1] - A[1]) * d2x) / den
            u = ((B[0] - A[0]) * d1y - (B[1] - A[1]) * d1x) / den
            if t < -0.02 or t > 1.02 or u < -0.02 or u > 1.02:
                continue
            if abs(A[5] * B[5] + A[6] * B[6]) > 0.96:
                continue
            x, y = A[0] + d1x * t, A[1] + d1y * t
            key = (round(x / 30), round(y / 30))
            if key in seen:
                continue
            seen.add(key)
            out.append((x, y, (A[5], A[6]), (B[5], B[6]), max(A[4], B[4])))
            if len(out) >= cap:
                return out
    return out


def build_city_props(mapdoc, prims, cx, cy):
    """Фонарные/контактные опоры, провода, светофоры, остановки, депо."""
    roads = mapdoc.get("roads") or []
    idx = RoadIndex(roads)
    L = lambda x, y: (x - cx, -(y - cy))

    # --- опоры контактной сети + фундаменты
    pole_pr = Prim("catenary_poles", None, "#8d9298")
    found_pr = Prim("catenary_foundations", None, "#a9a49a")
    wide_pr = Prim("catenary_truss", None, "#7d858c")
    wire_pr = Prim("catenary_wires", None, "#2b3036")
    n_poles = 0
    H = 6.4
    for t in mapdoc.get("trolley") or []:
        pts = t.get("p") or []
        w = t.get("w") or 9
        if len(pts) < 2:
            continue
        for i in range(len(pts) - 1):
            a, b = pts[i], pts[i + 1]
            Lp = math.hypot(b[0] - a[0], b[1] - a[1])
            if Lp < 0.5:
                continue
            ux, uy = (b[0] - a[0]) / Lp, (b[1] - a[1]) / Lp
            nx, ny = -uy, ux
            # провода: две пары на высоте H
            for off in (-0.75, 0.75):
                x1, z1 = L(a[0] + nx * off, a[1] + ny * off)
                x2, z2 = L(b[0] + nx * off, b[1] + ny * off)
                yaw = math.atan2(-(z2 - z1), x2 - x1)
                box_prim(wire_pr, (x1 + x2) / 2, H, (z1 + z2) / 2,
                         math.hypot(x2 - x1, z2 - z1), 0.05, 0.05, yaw)
            d = 0.0
            while d < Lp:
                px, py = a[0] + ux * d, a[1] + uy * d
                side = 1 if n_poles % 2 else -1
                sx, sy = px + nx * (w / 2 + 0.7) * side, py + ny * (w / 2 + 0.7) * side
                lx, lz = L(sx, sy)
                if w >= 13.5:
                    for sxx in (-0.45, 0.45):
                        box_prim(wide_pr, lx + sxx, 0.2, lz, 0.14, 9.2, 0.14, 0.0)
                    for k in range(6):
                        box_prim(wide_pr, lx, 0.9 + k * 1.55, lz, 0.98, 0.1, 0.1, 0.0)
                else:
                    box_prim(pole_pr, lx, 0.0, lz, 0.22, 8.6, 0.22, 0.0)
                box_prim(found_pr, lx, 0.0, lz, 0.75, 0.45, 0.75, 0.0)
                # кронштейн к проводам
                for off in (-0.75, 0.75):
                    wx, wz = L(px + nx * off, py + ny * off)
                    yaw = math.atan2(-(wz - lz), wx - lx)
                    box_prim(wire_pr, (lx + wx) / 2, H + 0.9, (lz + wz) / 2,
                             math.hypot(wx - lx, wz - lz) + 0.05, 0.07, 0.07, yaw)
                n_poles += 1
                d += 32
    for pr in (pole_pr, found_pr, wide_pr, wire_pr):
        if pr.idx:
            prims.append(pr)

    # --- светофоры
    masts = Prim("traffic_lights", None, "#3b3f45")
    red = Prim("light_red", None, "#ff3524")
    yel = Prim("light_yellow", None, "#ffc42e")
    grn = Prim("light_green", None, "#37e06a")
    cross = street_intersections(roads)
    for (x, y, ax, ay, w) in cross:
        off = max(6.5, w / 2 + 3.2)
        for sx, sy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            px = x + (ax[0] * sx + ay[0] * sy) * off
            py = y + (ax[1] * sx + ay[1] * sy) * off
            lx, lz = L(px, py)
            yaw = math.atan2(-(L(x, y)[1] - lz), L(x, y)[0] - lx)
            box_prim(masts, lx, 0.0, lz, 0.16, 5.4, 0.16, 0.0)
            box_prim(masts, lx, 4.4, lz, 0.36, 1.16, 0.26, yaw)
            for k, pr in enumerate((red, yel, grn)):
                box_prim(pr, lx, 5.28 - k * 0.34, lz, 0.22, 0.22, 0.12, yaw)
    for pr in (masts, red, yel, grn):
        if pr.idx:
            prims.append(pr)

    # --- остановки у бордюра
    shel = Prim("stop_shelters", None, "#9aa3ad")
    glass = Prim("stop_glass", None, "#a9c3d4")
    bench = Prim("stop_bench", None, "#6e5238")
    sign = Prim("stop_signs", None, "#f2f4f6")
    def trolley_dist(x, y):
        best = 999.0
        for t in mapdoc.get("trolley") or []:
            pts = t.get("p") or []
            for i in range(len(pts) - 1):
                x1, y1 = pts[i]
                x2, y2 = pts[i + 1]
                dx, dy = x2 - x1, y2 - y1
                L2 = dx * dx + dy * dy or 1
                tt = ((x - x1) * dx + (y - y1) * dy) / L2
                tt = 0.0 if tt < 0 else 1.0 if tt > 1 else tt
                d = math.hypot(x - (x1 + dx * tt), y - (y1 + dy * tt))
                if d < best:
                    best = d
        return best

    stops = []
    _dbg = [0, 0, 0, 0]
    for st in (mapdoc.get("meta", {}).get("stops") or []):
        _dbg[0] += 1
        sx, sy = st["x"], st["y"]
        if trolley_dist(sx, sy) > 45:
            continue
        _dbg[1] += 1
        ri = idx.nearest(sx, sy)
        if not ri or ri[0] > 26:
            continue
        _dbg[2] += 1
        if any(math.hypot(sx - q[0], sy - q[1]) < 120 for q in stops):
            continue
        stops.append((sx, sy))
    print("остановки: всего %d, у троллейбуса %d, у дороги %d, принято %d" % (_dbg[0], _dbg[1], _dbg[2], len(stops)))
    for (x, y) in stops:
        lx, lz = L(x, y)
        yaw = 0.0
        box_prim(shel, lx, 2.5, lz, 4.6, 0.16, 2.1, yaw)
        for sxx in (-2.1, 2.1):
            for szz in (-0.85, 0.85):
                box_prim(shel, lx + sxx, 0.0, lz + szz, 0.12, 2.5, 0.12, yaw)
        box_prim(glass, lx, 0.55, lz - 0.9, 4.4, 1.9, 0.06, yaw)
        box_prim(bench, lx, 0.5, lz - 0.55, 3.2, 0.1, 0.42, yaw)
        box_prim(shel, lx - 2.6, 0.0, lz + 0.4, 0.12, 3.0, 0.12, yaw)
        box_prim(sign, lx - 2.6, 2.55, lz + 0.4, 1.1, 0.82, 0.06, yaw)
    for pr in (shel, glass, bench, sign):
        if pr.idx:
            prims.append(pr)

    # --- депо №2 (Свердловский тракт, 9а)
    lat0, lon0 = mapdoc["meta"]["origin"]
    dlat, dlon = 55.227889 - lat0, 61.377293 - lon0
    dpx = dlon * 111320.0 * math.cos(math.radians(lat0))
    dpy = dlat * 111320.0
    # если рядом дорога — отодвигаем площадку
    ri = idx.nearest(dpx, dpy)
    if ri and ri[0] < 34:
        for r in range(40, 240, 25):
            for a in range(12):
                ang = a * math.pi / 6
                cx2, cy2 = dpx + math.cos(ang) * r, dpy + math.sin(ang) * r
                r2 = idx.nearest(cx2, cy2)
                if r2 and r2[0] > 34:
                    dpx, dpy = cx2, cy2
                    break
            else:
                continue
            break
    dsh = Prim("depot_shed", None, "#8d949c")
    dro = Prim("depot_roof", None, "#6d747c")
    dfen = Prim("depot_fence", None, "#7d858c")
    dtb = Prim("depot_trolleybuses", None, "#eef1f3")
    lx, lz = L(dpx, dpy)
    box_prim(dsh, lx, 0.0, lz, 48, 9, 20, 0.0)
    box_prim(dro, lx, 9.0, lz, 50, 0.5, 22, 0.0)
    for i in range(5):
        box_prim(dfen, lx - 20 + i * 10, 0.0, lz + 10.2, 7, 6, 0.3, 0.0)
    for (ox, oz, sx2, sz2) in ((0, -32, 72, 0.12), (0, 32, 72, 0.12), (-36, 0, 0.12, 64), (36, 0, 0.12, 64)):
        box_prim(dfen, lx + ox, 0.0, lz + oz, sx2, 2.0, sz2, 0.0)
    for i in range(3):
        for j in range(4):
            tx, tz = lx - 24 + j * 9.5, lz + 16 + i * 6.4
            box_prim(dtb, tx, 0.5, tz, 2.55, 2.5, 12, 0.0)
    for pr in (dsh, dro, dfen, dtb):
        if pr.idx:
            prims.append(pr)
    print("опоры: %d, перекрёстков: %d, остановок: %d" % (n_poles, len(cross), len(stops)))


def build(mapdoc):
    prims = []
    meta = mapdoc["meta"]
    ex, ey = meta["extent"]
    cx, cy = meta["center"]

    bx0, by0, bx1, by1 = map_bounds(mapdoc)
    gx0, gx1 = bx0 - cx, bx1 - cx
    gz0, gz1 = -(by1 - cy), -(by0 - cy)
    p = Prim("ground", "grass", "#b9bfa8")
    p.quad((gx0, 0, gz0), (gx1, 0, gz0), (gx1, 0, gz1), (gx0, 0, gz1), (0, 1, 0),
           ((gx0 / 26, -gz0 / 26), (gx1 / 26, -gz0 / 26), (gx1 / 26, -gz1 / 26), (gx0 / 26, -gz1 / 26)))
    prims.append(p)

    def flat(items, colors, y, prefix, tex_map, default_tex, default_col, mod=8.0):
        by = {}
        for it in items:
            by.setdefault(it.get("k", "other"), []).append(it)
        for k, arr in by.items():
            pr = Prim(prefix + "_" + k, (tex_map or {}).get(k, default_tex),
                      colors.get(k, default_col), True)
            for it in arr:
                ring = it.get("p")
                if not ring or len(ring) < 4:
                    continue
                r = [(px - cx, py - cy) for px, py in ring]
                for a, b, c in ear_clip(r):
                    pr.tri((a[0], y, -a[1]), (b[0], y, -b[1]), (c[0], y, -c[1]), (0, 1, 0),
                           (a[0] / mod, a[1] / mod), (b[0] / mod, b[1] / mod),
                           (c[0] / mod, c[1] / mod))
            if pr.idx:
                prims.append(pr)

    def ribbons(items, y, name, tex_name, color, width_fn, mod=8.0):
        pr = Prim(name, tex_name, color, True)
        for it in items:
            pts = it.get("p")
            if not pts or len(pts) < 2:
                continue
            hw = width_fn(it) / 2
            acc = 0.0
            for i in range(len(pts) - 1):
                ax, ay = pts[i][0] - cx, pts[i][1] - cy
                bx, by = pts[i + 1][0] - cx, pts[i + 1][1] - cy
                dx, dy = bx - ax, by - ay
                L = math.hypot(dx, dy)
                if L < 0.05:
                    continue
                nx, ny = -dy / L * hw, dx / L * hw
                A = (ax + nx, y, -(ay + ny))
                B = (bx + nx, y, -(by + ny))
                C = (bx - nx, y, -(by - ny))
                D = (ax - nx, y, -(ay - ny))
                u0, u1 = acc / mod, (acc + L) / mod
                pr.quad(A, B, C, D, (0, 1, 0),
                        ((u0, -hw / mod), (u1, -hw / mod), (u1, hw / mod), (u0, hw / mod)))
                acc += L
        if pr.idx:
            prims.append(pr)

    flat(mapdoc["landuse"], LAND_COL, 0.05, "landuse", LAND_TEX, None, "#cfc9bb")
    flat(mapdoc["green"], GREEN_COL, 0.12, "green", {}, "grass", "#8fae63")
    flat(mapdoc["water"], {"water": "#5d93b3"}, 0.16, "water", {}, None, "#5d93b3")
    ribbons(mapdoc["waterlines"], 0.15, "waterways", None, "#7fb4d1",
            lambda it: max(3.0, it.get("w", 6)))
    ribbons(mapdoc["rail"], 0.19, "rail", None, "#7d7b76", lambda it: 3.0)

    def bucket_of(c):
        if c in ("motorway", "trunk", "motorway_link", "trunk_link"):
            return "trunk"
        if c in ("primary", "primary_link"):
            return "primary"
        if c in ("secondary", "secondary_link", "tertiary", "tertiary_link"):
            return "secondary"
        if c in ("footway", "path", "steps", "cycleway", "pedestrian"):
            return "path"
        return "minor"

    yb = 0.24
    for key in ["path", "minor", "secondary", "primary", "trunk"]:
        items = [r for r in mapdoc["roads"] if bucket_of(r["c"]) == key]
        ribbons(items, yb, "roads_" + key, "asphalt", ROAD_TINT[key],
                lambda it: max(1.6, it.get("w", 4)))
        yb += 0.015

    walks = []
    for r in mapdoc["roads"]:
        if r["c"] not in ("motorway", "trunk", "primary", "secondary", "tertiary",
                          "residential", "unclassified", "living_street"):
            continue
        if len(r["p"]) < 2:
            continue
        off = max(1.5, r["w"] / 2 + 1.75)
        for side in (1, -1):
            walks.append({"p": offset_pts(r["p"], side * off)})
    ribbons(walks, 0.235, "sidewalks", "paving", "#d6d2c8", lambda it: 3.2)

    curbs = []
    for r in mapdoc["roads"]:
        if r["c"] in ("footway", "path", "steps", "cycleway", "pedestrian", "track"):
            continue
        w = max(1.6, r.get("w", 4))
        if w < 5.5 or len(r["p"]) < 2:
            continue
        for side in (1, -1):
            curbs.append({"p": offset_pts(r["p"], side * (w / 2.0 + 0.12))})
    ribbons(curbs, 0.30, "curbs", "curb", "#ffffff", lambda it: 0.34, mod=2.0)

    if mapdoc.get("tram"):
        rails = []
        for t in mapdoc["tram"]:
            if len(t["p"]) < 2:
                continue
            for side in (1, -1):
                rails.append({"p": offset_pts(t["p"], side * 0.76)})
        ribbons(rails, 0.325, "tram_rails", None, "#8b8981", lambda it: 0.16)

    buckets = {}
    for b in mapdoc["buildings"]:
        ring = b.get("p")
        if not ring or len(ring) < 4:
            continue
        kind = b["k"] if b["k"] in FACADE_SETS else "other"
        variants = facade_variants(b)
        v = variants[int(hash_frac(ring[0][0], ring[0][1]) * len(variants)) % len(variants)]
        key = kind + "@" + v
        bkt = buckets.get(key)
        if bkt is None:
            bkt = buckets[key] = (Prim("buildings_" + key, v, "#ffffff"),
                                  Prim("roofs_" + key, "roof_flat", "#ffffff"))
        walls, roofs = bkt
        h = max(1.6, float(b.get("h", 10)))
        r = [(px - cx, py - cy) for px, py in ring]
        if signed_area(r) < 0:
            r = list(reversed(r))
        for i in range(len(r) - 1):
            ax, ay = r[i]
            bx, by = r[i + 1]
            dx, dy = bx - ax, by - ay
            L = math.hypot(dx, dy)
            if L < 0.05:
                continue
            nrm = (dy / L, 0, dx / L)
            A = (ax, 0, -ay)
            B = (bx, 0, -by)
            C = (bx, h, -by)
            D = (ax, h, -ay)
            walls.quad(A, B, C, D, nrm, ((0, 0), (L / 3.0, 0), (L / 3.0, h / 3.0), (0, h / 3.0)))
        for a, bb, c in ear_clip(r + [r[0]]):
            roofs.tri((a[0], h, -a[1]), (bb[0], h, -bb[1]), (c[0], h, -c[1]), (0, 1, 0),
                      (a[0] / 8, -a[1] / 8), (bb[0] / 8, -bb[1] / 8), (c[0] / 8, -c[1] / 8))
    for walls, roofs in buckets.values():
        if walls.idx:
            prims.append(walls)
        if roofs.idx:
            prims.append(roofs)

    # --- первые этажи: витрины и входные группы
    shop = Prim("shopfronts", "facade_shopfront", "#ffffff")
    balcony = Prim("balconies", None, "#cdc7bd", double=True)
    glass = Prim("balcony_glass", None, "#aec4d2", double=True)
    nbox = 0
    for b in mapdoc["buildings"]:
        ring = b.get("p")
        if not ring or len(ring) < 4:
            continue
        h = max(1.6, float(b.get("h", 10)))
        lv = max(1, int(round((h - 0.8) / 3)))
        kind = b.get("k")
        r = [(px - cx, py - cy) for px, py in ring]
        if signed_area(r) < 0:
            r = list(reversed(r))
        if h >= 9 and lv >= 3 and kind in ("residential", "commercial", "public"):
            gh = min(3.9, h * 0.4)
            for i in range(len(r) - 1):
                ax, ay = r[i]
                bx, by = r[i + 1]
                dx, dy = bx - ax, by - ay
                L = math.hypot(dx, dy)
                if L < 0.4:
                    continue
                nx, ny = dy / L * 0.07, -dx / L * 0.07
                shop.quad((ax + nx, 0.0, -(ay + ny)), (bx + nx, 0.0, -(by + ny)),
                          (bx + nx, gh, -(by + ny)), (ax + nx, gh, -(ay + ny)),
                          (ny, 0, nx), ((0, 0), (L / 3.0, 0), (L / 3.0, gh / 3.0), (0, gh / 3.0)))
        # балконы/лоджии для домов от 5 этажей
        if lv < 5 or h < 14 or kind not in ("residential", "commercial", "public"):
            continue
        gh = 3.9
        for i in range(len(r) - 1):
            ax, ay = r[i]
            bx, by = r[i + 1]
            ex, ey = bx - ax, by - ay
            L = math.hypot(ex, ey)
            if L < 8:
                continue
            ux, uy = ex / L, ey / L
            nx, ny = uy, -ux
            yaw = math.atan2(uy, ux)
            n_slots = min(12, int(L / 4.2))
            if n_slots < 1:
                continue
            bw = min(3.1, (L / n_slots) * 0.72)
            for s2 in range(n_slots):
                if nbox > 9000:
                    break
                t = (s2 + 0.5) / n_slots
                bxp = ax + ex * t + nx * 0.75
                byp = ay + ey * t + ny * 0.75
                skip_low = hash_frac(bxp * 0.9, byp * 0.6) > 0.35
                for f in range(1, lv):
                    y0 = gh + (f - 1) * 3.0
                    if f < 2 and skip_low:
                        continue
                    box_prim(balcony, bxp - cx, y0 + 0.11, -(byp - cy), bw, 0.22, 1.5, yaw)
                    # остекление — одной плоскостью (экономим вершины)
                    gx = bxp - cx + nx * 0.72
                    gz = -(byp - cy + ny * 0.72)
                    ca2, sa2 = math.cos(yaw), math.sin(yaw)
                    hw2 = bw * 0.49
                    glass.quad((gx - ca2 * hw2, y0 + 0.25, gz + sa2 * hw2),
                               (gx + ca2 * hw2, y0 + 0.25, gz - sa2 * hw2),
                               (gx + ca2 * hw2, y0 + 1.65, gz - sa2 * hw2),
                               (gx - ca2 * hw2, y0 + 1.65, gz + sa2 * hw2),
                               (sa2, 0, ca2), ((0, 0), (1, 0), (1, 1), (0, 1)))
                    nbox += 1
                    if nbox > 9000:
                        break
    if shop.idx:
        prims.append(shop)
    if balcony.idx:
        prims.append(balcony)
        prims.append(glass)

    # --- припаркованные машины у проезжей части
    cars = Prim("cars", None, "#d6d8db", double=True)
    rnd = 12345
    ncar = 0
    for r in mapdoc["roads"]:
        w = r.get("w", 6)
        if w < 5.5 or r.get("t"):
            continue
        pts = r["p"]
        for i in range(len(pts) - 1):
            ax, ay = pts[i]
            bx, by = pts[i + 1]
            L = math.hypot(bx - ax, by - ay)
            if L < 4:
                continue
            ux, uy = (bx - ax) / L, (by - ay) / L
            nx, ny = -uy, ux
            d = 6.0
            while d < L and ncar < 3000:
                rnd = (rnd * 1103515245 + 12345) % 2147483648
                if (rnd / 2147483648.0) < 0.16:
                    side = 1 if (rnd % 2) else -1
                    off = w / 2 - 1.15
                    px = ax + ux * d + nx * off * side
                    py = ay + uy * d + ny * off * side
                    box_prim(cars, px - cx, 0.34, -(py - cy), 4.5, 1.3, 1.85,
                             math.atan2(uy, ux))
                    ncar += 1
                d += 9.0
    if cars.idx:
        prims.append(cars)

    trees = meta.get("trees") or []
    if trees:
        pr = Prim("trees", "tree", "#ffffff", double=True, alpha_mask=True)
        w, hh = 7.5, 9.5
        for tx, ty in trees:
            x, z = tx - cx, -(ty - cy)
            for ang in (0.0, math.pi / 2):
                ca, sa = math.cos(ang), math.sin(ang)
                ax, az = -w / 2 * ca, -w / 2 * sa
                bx, bz = w / 2 * ca, w / 2 * sa
                A = (x + ax, 0.1, z + az)
                B = (x + bx, 0.1, z + bz)
                C = (x + bx, 0.1 + hh, z + bz)
                D = (x + ax, 0.1 + hh, z + az)
                pr.quad(A, B, C, D, (-sa, 0, ca), ((0, 0), (1, 0), (1, 1), (0, 1)))
        prims.append(pr)

    build_city_props(mapdoc, prims, cx, cy)
    return prims


class GLB:
    def __init__(self):
        self.bin = bytearray()
        self.views, self.accessors, self.materials = [], [], []
        self.meshes, self.nodes = [], []
        self.images, self.textures = [], []
        self.tex_index = {}

    def _view(self, data, target=None):
        while len(self.bin) % 4:
            self.bin.append(0)
        off = len(self.bin)
        self.bin.extend(data)
        v = {"buffer": 0, "byteOffset": off, "byteLength": len(data)}
        if target:
            v["target"] = target
        self.views.append(v)
        return len(self.views) - 1

    def _acc(self, view, count, ctype, atype, mn=None, mx=None):
        a = {"bufferView": view, "componentType": ctype, "count": count, "type": atype}
        if mn is not None:
            a["min"] = mn
            a["max"] = mx
        self.accessors.append(a)
        return len(self.accessors) - 1

    def texture(self, name):
        if name in self.tex_index:
            return self.tex_index[name]
        vi = self._view(tex(name))
        self.images.append({"bufferView": vi, "mimeType": "image/png", "name": name})
        self.textures.append({"sampler": 0, "source": len(self.images) - 1})
        self.tex_index[name] = len(self.textures) - 1
        return self.tex_index[name]

    def add_prim(self, p):
        if not p.idx:
            return
        pos = struct.pack("<%df" % len(p.pos), *p.pos)
        nrm = struct.pack("<%df" % len(p.nrm), *p.nrm)
        uvs = struct.pack("<%df" % len(p.uv), *p.uv)
        idx = struct.pack("<%dI" % len(p.idx), *p.idx)
        mn = [min(p.pos[i::3]) for i in range(3)]
        mx = [max(p.pos[i::3]) for i in range(3)]
        va = self._view(pos, 34962)
        vn = self._view(nrm, 34962)
        vu = self._view(uvs, 34962)
        vi = self._view(idx, 34963)
        aa = self._acc(va, len(p.pos) // 3, 5126, "VEC3", mn, mx)
        an = self._acc(vn, len(p.nrm) // 3, 5126, "VEC3")
        au = self._acc(vu, len(p.uv) // 2, 5126, "VEC2")
        ai = self._acc(vi, len(p.idx), 5125, "SCALAR")

        mat = {"name": p.name,
               "pbrMetallicRoughness": {"baseColorFactor": p.color,
                                        "metallicFactor": 0.0, "roughnessFactor": 0.9},
               "doubleSided": bool(p.double)}
        if p.tex:
            mat["pbrMetallicRoughness"]["baseColorTexture"] = {"index": self.texture(p.tex)}
            nt = NORMAL_FOR.get(p.tex)
            if nt and os.path.exists(os.path.join("web/tex", nt + ".png")):
                mat["normalTexture"] = {"index": self.texture(nt),
                                        "scale": 0.9 if p.tex != "curb" else 0.7}
        if p.name.startswith("water"):
            mat["pbrMetallicRoughness"]["roughnessFactor"] = 0.15
            mat["normalTexture"] = {"index": self.texture("water_normal"), "scale": 0.6}
        if p.alpha_mask:
            mat["alphaMode"] = "MASK"
            mat["alphaCutoff"] = 0.5
        self.materials.append(mat)

        self.meshes.append({"name": p.name, "primitives": [{
            "attributes": {"POSITION": aa, "NORMAL": an, "TEXCOORD_0": au},
            "indices": ai, "material": len(self.materials) - 1, "mode": 4}]})
        self.nodes.append({"name": p.name, "mesh": len(self.meshes) - 1})

    def write(self, path, extras=None):
        self.nodes.append({"name": "District", "children": list(range(len(self.nodes))),
                           **({"extras": extras} if extras else {})})
        doc = {
            "asset": {"version": "2.0", "generator": "osm-citymap-export textured"},
            "scene": 0,
            "scenes": [{"name": "District", "nodes": [len(self.nodes) - 1]}],
            "nodes": self.nodes,
            "meshes": self.meshes,
            "materials": self.materials,
            "accessors": self.accessors,
            "bufferViews": self.views,
            "buffers": [{"byteLength": len(self.bin)}],
            "images": self.images,
            "textures": self.textures,
            "samplers": [{"magFilter": 9729, "minFilter": 9987,
                          "wrapS": 10497, "wrapT": 10497}],
        }
        js = json.dumps(doc, separators=(",", ":")).encode()
        while len(js) % 4:
            js += b" "
        bin_ = bytes(self.bin)
        while len(bin_) % 4:
            bin_ += b"\x00"
        total = 12 + 8 + len(js) + 8 + len(bin_)
        with open(path, "wb") as f:
            f.write(struct.pack("<III", 0x46546C67, 2, total))
            f.write(struct.pack("<II", len(js), 0x4E4F534A))
            f.write(js)
            f.write(struct.pack("<II", len(bin_), 0x004E4942))
            f.write(bin_)
        return total


def main():
    name = sys.argv[1] if len(sys.argv) > 1 else "district"
    mapdoc = merge_quadrants(json.load(open("web/map.json")))
    print("зданий после слияния:", len(mapdoc.get("buildings") or []),
          "дорог:", len(mapdoc.get("roads") or []))
    os.makedirs("out/godot", exist_ok=True)
    os.makedirs("release/godot_project", exist_ok=True)
    g = GLB()
    for p in build(mapdoc):
        g.add_prim(p)
    meta = mapdoc["meta"]
    path = os.environ.get("GLB_OUT", "release/godot_project/" + name + ".glb")
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    total = g.write(path, {
        "title": meta.get("title"),
        "bbox": meta.get("bbox"),
        "extent_m": meta.get("extent"),
        "buildings": meta["counts"]["buildings"],
        "source": "OpenStreetMap contributors, ODbL 1.0",
        "axes": "X=восток, Y=вверх, Z=юг (север = -Z), метры",
        "uv": "фасад 3 м, покрытия 8 м - текстуры тайлятся по реальному масштабу",
    })
    print("%s: %.1f МБ, материалов %d, текстур %d, нод %d" %
          (path, total / 1048576, len(g.materials), len(g.textures), len(g.nodes)))


if __name__ == "__main__":
    main()
