"""Сборка OSM-данных в игровые слои (локальные метры) + проверочный PNG-план.

Использование: python3 scripts/build_map.py <имя>
Вход:  data/<имя>_raw.json
Выход: web/map.json, out/<имя>_plan.png, data/<имя>_geo/*.geojson
"""
import json, math, os, sys, random

R = 6378137.0
TAU = 2 * math.pi

# ---------------------------------------------------------------- геометрия

def haversine_projector(lat0, lon0):
    kx = R * math.cos(math.radians(lat0))
    ky = R
    return lambda lon, lat: ((lon - lon0) * math.radians(1) * kx,
                             (lat - lat0) * math.radians(1) * ky)

def ring_area(pts):
    a = 0.0
    for i in range(len(pts) - 1):
        a += pts[i][0] * pts[i + 1][1] - pts[i + 1][0] * pts[i][1]
    return abs(a) / 2

def dp(pts, tol):
    """Дуглас-Пекер для замкнутого/открытого контура."""
    if len(pts) < 3 or tol <= 0:
        return pts
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    t2 = tol * tol
    while stack:
        a, b = stack.pop()
        if b <= a + 1:
            continue
        ax, ay = pts[a]; bx, by = pts[b]
        dx, dy = bx - ax, by - ay
        dd = dx * dx + dy * dy
        best, bi = -1.0, -1
        for i in range(a + 1, b):
            px, py = pts[i]
            if dd == 0:
                d2 = (px - ax) ** 2 + (py - ay) ** 2
            else:
                t = ((px - ax) * dx + (py - ay) * dy) / dd
                t = 0.0 if t < 0 else (1.0 if t > 1 else t)
                qx, qy = ax + t * dx, ay + t * dy
                d2 = (px - qx) ** 2 + (py - qy) ** 2
            if d2 > best:
                best, bi = d2, i
        if best > t2:
            keep[bi] = True
            stack.append((a, bi)); stack.append((bi, b))
    return [p for p, k in zip(pts, keep) if k]

def point_in_poly(pt, ring):
    x, y = pt
    inside = False
    n = len(ring)
    for i in range(n):
        x1, y1 = ring[i][0], ring[i][1]
        x2, y2 = ring[(i + 1) % n][0], ring[(i + 1) % n][1]
        if (y1 > y) != (y2 > y):
            xi = x1 + (y - y1) * (x2 - x1) / (y2 - y1 + 1e-12)
            if x < xi:
                inside = not inside
    return inside

def stitch(segments):
    """Склеивает набор линий в замкнутые кольца (для мультиполигонов)."""
    segs = [list(s) for s in segments if len(s) >= 2]
    rings = []
    while segs:
        cur = segs.pop(0)
        changed = True
        while changed and (cur[0][0] != cur[-1][0] or cur[0][1] != cur[-1][1]):
            changed = False
            for i, s in enumerate(segs):
                if s[0] == cur[-1]:
                    cur += s[1:]; segs.pop(i); changed = True; break
                if s[-1] == cur[-1]:
                    cur += list(reversed(s))[1:]; segs.pop(i); changed = True; break
                if s[-1] == cur[0]:
                    cur = s[:-1] + cur; segs.pop(i); changed = True; break
                if s[0] == cur[0]:
                    cur = list(reversed(s))[:-1] + cur; segs.pop(i); changed = True; break
        if len(cur) >= 4 and cur[0] == cur[-1]:
            rings.append(cur)
    return rings

# ---------------------------------------------------------------- высоты

def num(v):
    if v is None:
        return None
    v = str(v).replace(",", ".").split(";")[0].strip()
    out = ""
    for ch in v:
        if ch.isdigit() or ch == ".":
            out += ch
        elif out:
            break
    try:
        return float(out)
    except ValueError:
        return None

DEFAULT_H = {
    "house": 7, "detached": 7, "semi": 7, "terrace": 8, "bungalow": 4, "hut": 3,
    "garage": 3, "garages": 3, "shed": 3, "carport": 3, "kiosk": 3,
    "industrial": 8, "warehouse": 9, "hangar": 11, "factory": 9, "manufacture": 8,
    "retail": 7, "commercial": 12, "office": 15, "supermarket": 7,
    "school": 11, "university": 16, "college": 13, "kindergarten": 6, "hospital": 16,
    "church": 22, "cathedral": 30, "chapel": 10, "temple": 14, "mosque": 20,
    "apartments": 15, "residential": 15, "dormitory": 15, "hotel": 20,
    "roof": 5, "service": 4, "yes": 12, "construction": 8, "greenhouse": 4,
    "sports_hall": 10, "stadium": 14, "train_station": 12, "transportation": 8,
}

def building_height(tags, floors_from_parts=False):
    h = num(tags.get("height"))
    if h and 1.5 <= h <= 400:
        return h
    lv = num(tags.get("building:levels"))
    if lv and 0.5 <= lv <= 100:
        return max(2.5, lv * 3.0 + 0.8)
    bt = tags.get("building", "yes")
    if bt.startswith("apartments"):
        return 15
    return DEFAULT_H.get(bt, 10)

def kind_of(tags):
    b = tags.get("building", "yes")
    if b in ("apartments", "residential", "dormitory") or b.startswith("apartments"):
        return "residential"
    if b in ("house", "detached", "semi", "terrace", "bungalow", "hut", "cabin"):
        return "house"
    if b in ("garage", "garages", "shed", "carport", "kiosk", "hut"):
        return "utility"
    if b in ("industrial", "warehouse", "factory", "manufacture", "hangar", "storage_tank", "silo"):
        return "industrial"
    if b in ("school", "university", "college", "kindergarten", "hospital", "church",
             "cathedral", "chapel", "temple", "mosque", "civic", "public", "government"):
        return "public"
    if b in ("retail", "commercial", "office", "supermarket", "hotel", "shop", "mall"):
        return "commercial"
    if b in ("train_station", "transportation", "roof", "service"):
        return "utility"
    return "other"


# ---------------------------------------------------------------- отсечение по рамке

def clip_poly(pts, xmin, ymin, xmax, ymax):
    """Сазерленд-Ходжман: полигон (без дырок) в прямоугольник."""
    def clip_edge(poly, inside, inter):
        out = []
        if not poly:
            return out
        for i in range(len(poly)):
            a, b = poly[i - 1], poly[i]
            ain, bin_ = inside(a), inside(b)
            if ain:
                if bin_:
                    out.append(b)
                else:
                    out.append(inter(a, b))
            elif bin_:
                out.append(inter(a, b)); out.append(b)
        return out

    def ix(xc):
        return lambda a, b: (xc, a[1] + (b[1] - a[1]) * (xc - a[0]) / ((b[0] - a[0]) or 1e-12))

    def iy(yc):
        return lambda a, b: (a[0] + (b[0] - a[0]) * (yc - a[1]) / ((b[1] - a[1]) or 1e-12), yc)

    poly = pts[:-1] if len(pts) > 3 and pts[0] == pts[-1] else pts[:]
    poly = clip_edge(poly, lambda q: q[0] >= xmin, ix(xmin))
    poly = clip_edge(poly, lambda q: q[0] <= xmax, ix(xmax))
    poly = clip_edge(poly, lambda q: q[1] >= ymin, iy(ymin))
    poly = clip_edge(poly, lambda q: q[1] <= ymax, iy(ymax))
    if len(poly) < 3:
        return None
    return poly + [poly[0]]

def clip_line(pts, xmin, ymin, xmax, ymax):
    """Разбивает ломаную на куски внутри рамки (Лианг-Барски)."""
    def seg_clip(a, b):
        x1, y1 = a; x2, y2 = b
        dx, dy = x2 - x1, y2 - y1
        p = [-dx, dx, -dy, dy]
        q = [x1 - xmin, xmax - x1, y1 - ymin, ymax - y1]
        u1, u2 = 0.0, 1.0
        for pi, qi in zip(p, q):
            if pi == 0:
                if qi < 0:
                    return None
            else:
                r = qi / pi
                if pi < 0:
                    if r > u2: return None
                    if r > u1: u1 = r
                else:
                    if r < u1: return None
                    if r < u2: u2 = r
        return ((x1 + u1 * dx, y1 + u1 * dy), (x1 + u2 * dx, y1 + u2 * dy))

    parts, cur = [], []
    for i in range(len(pts) - 1):
        c = seg_clip(pts[i], pts[i + 1])
        if c is None:
            if len(cur) >= 2:
                parts.append(cur)
            cur = []
            continue
        a, b = c
        if not cur:
            cur = [a, b]
        elif cur[-1] == a or abs(cur[-1][0] - a[0]) < 1e-6 and abs(cur[-1][1] - a[1]) < 1e-6:
            cur.append(b)
        else:
            if len(cur) >= 2:
                parts.append(cur)
            cur = [a, b]
    if len(cur) >= 2:
        parts.append(cur)
    return parts

# ---------------------------------------------------------------- слои

ROAD_W = {
    "motorway": 15.0, "motorway_link": 7.0, "trunk": 14.0, "trunk_link": 7.0,
    "primary": 12.5, "primary_link": 6.5, "secondary": 10.0, "secondary_link": 6.0,
    "tertiary": 8.0, "tertiary_link": 5.5, "unclassified": 6.5, "residential": 6.0,
    "living_street": 5.0, "pedestrian": 4.0, "service": 3.5, "track": 2.5,
    "footway": 2.0, "path": 1.8, "steps": 2.0, "cycleway": 2.0, "bridleway": 1.8,
    "busway": 7.0, "construction": 5.0, "raceway": 6.0,
}
ROAD_ORDER = ["motorway", "trunk", "primary", "secondary", "tertiary",
              "unclassified", "residential", "living_street", "pedestrian",
              "service", "track", "footway", "path", "steps", "cycleway", "busway"]

def road_class(t):
    hw = t.get("highway")
    if not hw:
        return None
    if hw in ROAD_W:
        return hw
    if hw in ("motorway_junction", "elevator", "platform", "corridor", "via_ferrata"):
        return None
    return "service"

LAND_KIND = {
    "residential": "residential", "industrial": "industrial", "commercial": "commercial",
    "retail": "commercial", "railway": "railway", "construction": "construction",
    "quarry": "quarry", "landfill": "quarry", "farmland": "farmland", "farmyard": "farmland",
    "meadow": "grass", "grass": "grass", "village_green": "grass", "recreation_ground": "grass",
    "cemetery": "cemetery", "allotments": "allotments", "orchard": "grass",
    "forest": "forest", "military": "industrial", "basin": "water", "reservoir": "water",
    "greenfield": "grass", "brownfield": "construction", "flowerbed": "grass",
    "plant_nursery": "grass", "religious": "public", "education": "public",
}

def main():
    name = sys.argv[1]
    title = None
    if "--title" in sys.argv:
        title = sys.argv[sys.argv.index("--title") + 1]
    raw = json.load(open(f"data/{name}_raw.json"))
    els = raw["elements"]
    s, w, n, e = raw["query_bbox"]
    lat0, lon0 = (n + s) / 2, (e + w) / 2
    prj = haversine_projector(lat0, lon0)

    ways = {}
    for el in els:
        if el["type"] == "way" and "geometry" in el:
            ways[el["id"]] = el

    def way_pts(wid):
        el = ways.get(wid)
        if not el:
            return None
        return [(p["lat"], p["lon"]) for p in el["geometry"] if p]

    def proj_ring(latlon, tol=0.35, close=True):
        pts = [prj(lon, lat) for lat, lon in latlon]
        if close and pts and pts[0] != pts[-1]:
            pts.append(pts[0])
        return dp(pts, tol)

    def polys_from(el, tol, min_area):
        """Список полигонов {p, holes} из way или relation."""
        out = []
        t = el.get("tags", {})
        if el["type"] == "way":
            r = proj_ring([(p["lat"], p["lon"]) for p in el["geometry"]], tol)
            if len(r) >= 4 and ring_area(r) >= min_area:
                out.append({"p": r, "holes": []})
            return out
        outer, inner = [], []
        for m in el.get("members", []):
            if "geometry" not in m:
                continue
            seg = [prj(lon, lat) for lat, lon in
                   [(p["lat"], p["lon"]) for p in m["geometry"]]]
            if len(seg) < 2:
                continue
            (outer if m.get("role") != "inner" else inner).append(seg)
        for ring in stitch(outer):
            r = dp(ring, tol)
            if len(r) >= 4 and ring_area(r) >= min_area:
                out.append({"p": r, "holes": []})
        for ring in stitch(inner):
            r = dp(ring, tol)
            if len(r) < 4:
                continue
            # вложить в подходящий внешний контур
            probe = ((r[0][0] + r[len(r) // 2][0]) / 2, (r[0][1] + r[len(r) // 2][1]) / 2)
            for poly in out:
                if point_in_poly(probe, poly["p"]):
                    poly["holes"].append(r)
                    break
        return out

    layers = {"buildings": [], "roads": [], "water": [], "waterlines": [],
              "green": [], "landuse": [], "rail": [], "special": [],
              "tram": [], "trolley": []}

    bminx = bminy = 1e18
    bmaxx = bmaxy = -1e18

    def note_bounds(pts):
        nonlocal bminx, bminy, bmaxx, bmaxy
        for x, y in pts:
            bminx = min(bminx, x); bmaxx = max(bmaxx, x)
            bminy = min(bminy, y); bmaxy = max(bmaxy, y)

    # --- здания
    seen_b = set()
    for el in els:
        t = el.get("tags", {})
        if not t.get("building") or t.get("building") == "no":
            continue
        key = (el["type"], el["id"])
        if key in seen_b:
            continue
        seen_b.add(key)
        for poly in polys_from(el, 0.3, 12.0):
            h = building_height(t)
            k = kind_of(t)
            layers["buildings"].append({"p": poly["p"], "holes": poly["holes"],
                                        "h": round(h, 1), "k": k,
                                        "n": t.get("name", "")[:40]})
            note_bounds(poly["p"])

    # --- дороги / ж-д / водные линии
    for el in els:
        t = el.get("tags", {})
        if el["type"] != "way":
            continue
        if t.get("highway"):
            cls = road_class(t)
            if not cls or t.get("area") == "yes":
                continue
            pts = proj_ring([(p["lat"], p["lon"]) for p in el["geometry"]], 0.6, close=False)
            if len(pts) < 2:
                continue
            wd = ROAD_W.get(cls, 5.0)
            if t.get("lanes"):
                ln = num(t["lanes"])
                if ln and 1 <= ln <= 12:
                    wd = max(wd, ln * 3.4)
            layers["roads"].append({"p": pts, "c": cls, "w": round(wd, 1),
                                    "b": 1 if t.get("bridge") else 0,
                                    "t": 1 if t.get("tunnel") else 0,
                                    "n": t.get("name", "")[:48]})
            if t.get("trolley_wire") == "yes":
                layers["trolley"].append({"p": pts, "w": round(wd, 1)})
            note_bounds(pts)
        elif t.get("railway") == "tram":
            pts = proj_ring([(p["lat"], p["lon"]) for p in el["geometry"]], 0.6, close=False)
            if len(pts) >= 2:
                layers["tram"].append({"p": pts, "n": t.get("name", "")[:40],
                                       "b": 1 if t.get("bridge") else 0})
                note_bounds(pts)
        elif t.get("trolley_wire") == "yes":
            pts = proj_ring([(p["lat"], p["lon"]) for p in el["geometry"]], 1.0, close=False)
            if len(pts) >= 2:
                layers["trolley"].append({"p": pts})
                note_bounds(pts)
        elif t.get("railway") in ("rail", "light_rail", "narrow_gauge"):
            pts = proj_ring([(p["lat"], p["lon"]) for p in el["geometry"]], 0.8, close=False)
            if len(pts) >= 2:
                layers["rail"].append({"p": pts, "k": t["railway"],
                                       "b": 1 if t.get("bridge") else 0,
                                       "n": t.get("name", "")[:40]})
                note_bounds(pts)
        elif t.get("waterway") in ("river", "canal", "stream", "drain", "ditch"):
            pts = proj_ring([(p["lat"], p["lon"]) for p in el["geometry"]], 0.8, close=False)
            if len(pts) >= 2:
                ww = {"river": 40, "canal": 20, "stream": 6, "drain": 5, "ditch": 4}[t["waterway"]]
                if t.get("width"):
                    ww = max(ww, num(t["width"]) or 0)
                layers["waterlines"].append({"p": pts, "w": ww, "k": t["waterway"]})
                note_bounds(pts)
        elif t.get("man_made") in ("pier",):
            pts = proj_ring([(p["lat"], p["lon"]) for p in el["geometry"]], 0.5, close=False)
            if len(pts) >= 2:
                layers["special"].append({"p": pts, "w": 4.0, "k": "pier"})
        elif t.get("aeroway") in ("runway", "taxiway", "apron"):
            for poly in polys_from(el, 0.8, 200.0):
                layers["special"].append({"poly": poly, "k": t["aeroway"]})
                note_bounds(poly["p"])

    # --- вода, зелень, landuse
    def take_area(el, tol, min_area):
        return polys_from(el, tol, min_area)

    for el in els:
        t = el.get("tags", {})
        if not t or el["type"] not in ("way", "relation"):
            continue
        nat, lu, le, am = t.get("natural"), t.get("landuse"), t.get("leisure"), t.get("amenity")
        is_water = nat == "water" or lu in ("reservoir", "basin") or t.get("water") is not None
        if is_water:
            for poly in take_area(el, 1.0, 60.0):
                layers["water"].append({"p": poly["p"], "holes": poly["holes"],
                                        "n": t.get("name", "")[:40]})
                note_bounds(poly["p"])
            continue
        if nat in ("wood", "scrub", "grassland", "beach", "sand") or le in (
                "park", "garden", "nature_reserve", "common", "golf_course", "playground",
                "stadium", "track") or lu in LAND_KIND:
            kind = None
            if nat == "wood" or lu == "forest":
                kind = "forest"
            elif nat == "scrub":
                kind = "scrub"
            elif nat in ("grassland", "beach", "sand"):
                kind = "grass" if nat == "grassland" else "sand"
            elif le in ("park", "garden", "nature_reserve", "common", "golf_course"):
                kind = "park"
            elif le == "playground":
                kind = "playground"
            elif le in ("pitch", "stadium", "track"):
                kind = "pitch"
            elif am == "parking":
                kind = "parking"
            elif lu:
                kind = LAND_KIND.get(lu)
            if not kind:
                continue
            target = "green" if kind in ("forest", "scrub", "park", "grass", "pitch",
                                         "playground", "cemetery", "allotments", "sand") else "landuse"
            min_a = 80.0 if target == "green" else 150.0
            for poly in take_area(el, 1.2, min_a):
                layers[target].append({"p": poly["p"], "holes": poly["holes"], "k": kind,
                                       "n": t.get("name", "")[:40]})
                note_bounds(poly["p"])

    # --- остановки общественного транспорта (реальные точки OSM)
    stops = []
    for el in els:
        t = el.get("tags") or {}
        kind = None
        if t.get("railway") == "tram_stop":
            kind = "tram"
        elif t.get("highway") == "bus_stop":
            kind = "bus"
        elif t.get("public_transport") in ("platform", "stop_position"):
            kind = "platform" if t.get("public_transport") == "platform" else "stop"
        if not kind:
            continue
        if el.get("type") == "node":
            la, lo = el.get("lat"), el.get("lon")
            if la is None or lo is None:
                continue
            x, y = prj(la, lo)
        else:
            geo = el.get("geometry") or []
            if not geo:
                continue
            x = sum(g["lat"] for g in geo) / len(geo)
            y = sum(g["lon"] for g in geo) / len(geo)
            x, y = prj(x, y)
        name = (t.get("name") or "")[:48]
        stops.append({"x": round(x, 1), "y": round(y, 1), "k": kind, "n": name})
    # убираем дубли в радиусе 12 м
    uniq = []
    for st in stops:
        if any((st["x"] - q["x"]) ** 2 + (st["y"] - q["y"]) ** 2 < 144 for q in uniq):
            continue
        uniq.append(st)
    stops = uniq

    # --- деревья (детерминированная выборка внутри forest/park/scrub)
    rnd = random.Random(42)
    trees, MAXT = [], 14000
    for g in layers["green"]:
        if g["k"] not in ("forest", "park", "scrub"):
            continue
        pts = g["p"]
        xs = [p[0] for p in pts]; ys = [p[1] for p in pts]
        step = 13.0 if g["k"] == "forest" else 19.0
        y = min(ys)
        while y < max(ys):
            x = min(xs)
            while x < max(xs):
                if rnd.random() < (0.55 if g["k"] == "forest" else 0.3):
                    px, py = x + rnd.uniform(-step * .4, step * .4), y + rnd.uniform(-step * .4, step * .4)
                    if point_in_poly((px, py), pts):
                        trees.append([round(px, 1), round(py, 1)])
                        if len(trees) >= MAXT:
                            break
                x += step
            if len(trees) >= MAXT:
                break
            y += step


    # --- отсечение всего по рамке участка
    xmin, ymin = prj(w, s)
    xmax, ymax = prj(e, n)
    xmin, xmax = min(xmin, xmax), max(xmin, xmax)
    ymin, ymax = min(ymin, ymax), max(ymin, ymax)
    mx = my = 0.0

    def clip_objs(items, closed, min_points=2):
        out = []
        for it in items:
            src = it.get("p") if "p" in it else it.get("poly", {}).get("p")
            if src is None:
                out.append(it); continue
            if closed:
                c = clip_poly(src, xmin - mx, ymin - my, xmax + mx, ymax + my)
                if c and len(c) >= 4 and ring_area(c) >= 8.0:
                    it["p"] = c
                    if "holes" in it:
                        hs = []
                        for h in it["holes"]:
                            ch = clip_poly(h, xmin - mx, ymin - my, xmax + mx, ymax + my)
                            if ch and ring_area(ch) >= 8.0:
                                hs.append(ch)
                        it["holes"] = hs
                    out.append(it)
            else:
                ps = clip_line(src, xmin - mx, ymin - my, xmax + mx, ymax + my)
                for seg in (ps or []):
                    if len(seg) >= min_points:
                        cp = dict(it)
                        cp["p"] = [tuple(round(v, 1) for v in q) for q in seg]
                        out.append(cp)
        return out

    for key in ("buildings", "water", "green", "landuse"):
        layers[key] = clip_objs(layers[key], True)
    for key in ("roads", "rail", "waterlines", "tram", "trolley"):
        layers[key] = clip_objs(layers[key], False)
    sp = []
    for it in layers["special"]:
        if "poly" in it:
            c = clip_poly(it["poly"]["p"], xmin, ymin, xmax, ymax)
            if c and ring_area(c) >= 20:
                sp.append({**it, "poly": {"p": c, "holes": []}})
        else:
            for seg in clip_line(it["p"], xmin, ymin, xmax, ymax) or []:
                if len(seg) >= 2:
                    sp.append({**it, "p": [tuple(round(v, 1) for v in q) for q in seg]})
    layers["special"] = sp
    trees = [t for t in trees if xmin <= t[0] <= xmax and ymin <= t[1] <= ymax]

    # --- дороги: порядок от младших к старшим для наложения
    order = {c: i for i, c in enumerate(ROAD_ORDER)}
    layers["roads"].sort(key=lambda r: order.get(r["c"], 99), reverse=True)

    # реальные границы содержимого
    bminx = bminy = 1e18; bmaxx = bmaxy = -1e18
    for key, val in layers.items():
        for it in val:
            pts2 = it.get("p") or it.get("poly", {}).get("p") or []
            for x, y in pts2:
                bminx = min(bminx, x); bmaxx = max(bmaxx, x)
                bminy = min(bminy, y); bmaxy = max(bmaxy, y)
    if bminx > bmaxx:
        bminx = bminy = 0.0; bmaxx = bmaxy = 1.0

    meta = {
        "name": name,
        "title": title or name,
        "origin": [lat0, lon0],
        "bbox": [s, w, n, e],
        "extent": [round(bmaxx - bminx, 1), round(bmaxy - bminy, 1)],
        "center": [round((bminx + bmaxx) / 2, 1), round((bminy + bmaxy) / 2, 1)],
        "counts": {k: len(v) for k, v in layers.items()},
        "trees": trees,
        "stops": stops,
        "attribution": "Данные © OpenStreetMap contributors, ODbL 1.0",
    }

    os.makedirs("web", exist_ok=True)
    os.makedirs("out", exist_ok=True)
    doc = {"meta": meta, **layers}
    json.dump(doc, open("web/map.json", "w"), separators=(",", ":"))
    print("web/map.json", os.path.getsize("web/map.json") // 1024, "KB")
    print("meta:", meta["counts"], "extent_m:", meta["extent"], "trees:", len(trees), "stops:", len(stops))
    return doc, meta

if __name__ == "__main__":
    main()
