"""Маршруты троллейбуса Челябинска из OSM → web/routes.json

Берём отношения route=trolleybus (МУП «Челябгортранс»): номер, конечные, геометрию путей
и порядок остановок с названиями. Всё переводим в метры карты (как в map.json).

    python3 scripts/fetch_routes.py            # с кэшем в data/routes_raw.json
    python3 scripts/fetch_routes.py --refresh  # перекачать из Overpass
"""
import json
import math
import os
import sys
import time

import requests

BBOX = (55.10, 61.25, 55.30, 61.55)      # юг, запад, север, восток — весь город
CACHE = "data/routes_raw.json"
OUT = "web/routes.json"
MIRRORS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://overpass.osm.ch/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
]


def overpass(query, tries=3):
    last = None
    for attempt in range(tries):
        for m in MIRRORS:
            try:
                r = requests.post(m, data={"data": query}, timeout=(10, 240),
                                  headers={"User-Agent": "citymap/1.0"})
                if r.status_code == 200 and r.text.lstrip().startswith("{"):
                    d = r.json()
                    if d.get("elements"):
                        return d
                last = f"{m}: HTTP {r.status_code}"
            except Exception as e:
                last = f"{m}: {type(e).__name__}"
            time.sleep(2)
        time.sleep(5)
    raise SystemExit("Overpass не отдал данные: " + str(last))


def fetch():
    if os.path.exists(CACHE) and "--refresh" not in sys.argv:
        print("беру кэш", CACHE)
        return json.load(open(CACHE))

    print("→ отношения route=trolleybus")
    d = overpass('[out:json][timeout:240];rel["route"="trolleybus"](%s,%s,%s,%s);out tags;' % BBOX)
    ids = [e["id"] for e in d["elements"]]
    print("  маршрутов:", len(ids))

    print("→ состав и геометрия путей")
    d = overpass('[out:json][timeout:240];rel(id:%s);out body geom;' % ",".join(map(str, ids)))
    rels = [e for e in d["elements"] if e.get("type") == "relation"]

    stop_ids = set()
    for rel in rels:
        for mb in rel.get("members") or []:
            if mb["type"] == "node" and str(mb.get("role", "")).startswith("stop"):
                stop_ids.add(mb["ref"])
    print("→ названия остановок:", len(stop_ids))
    tags = {}
    ids_list = sorted(stop_ids)
    for i in range(0, len(ids_list), 120):
        chunk = ids_list[i:i + 120]
        d = overpass('[out:json][timeout:120];node(id:%s);out tags;' % ",".join(map(str, chunk)))
        for e in d["elements"]:
            tags[e["id"]] = e.get("tags") or {}
        time.sleep(1)

    raw = {"relations": rels, "stop_tags": {str(k): v for k, v in tags.items()}}
    os.makedirs("data", exist_ok=True)
    json.dump(raw, open(CACHE, "w"), ensure_ascii=False)
    print("  кэш:", os.path.getsize(CACHE) // 1024, "КБ")
    return raw


def simplify(pts, tol=3.0):
    """Дуглас—Пекер: убирает лишние точки, форма остаётся."""
    if len(pts) < 3:
        return pts
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        ax, ay = pts[a]
        bx, by = pts[b]
        dx, dy = bx - ax, by - ay
        norm = math.hypot(dx, dy) or 1e-9
        best, idx = 0.0, -1
        for i in range(a + 1, b):
            px, py = pts[i]
            dist = abs((px - ax) * dy - (py - ay) * dx) / norm
            if dist > best:
                best, idx = dist, i
        if best > tol and idx > 0:
            keep[idx] = True
            stack.append((a, idx))
            stack.append((idx, b))
    return [p for p, k in zip(pts, keep) if k]


def main():
    main_map = json.load(open("web/map.json"))
    lat0, lon0 = main_map["meta"]["origin"]
    kx = 111320.0 * math.cos(math.radians(lat0))
    ky = 111320.0

    def to_xy(lat, lon):
        return [round((lon - lon0) * kx, 1), round((lat - lat0) * ky, 1)]

    raw = fetch()
    tags = raw["stop_tags"]
    bbox_map = (-4200, -2600, 4200, 8400)      # грубые габариты загружаемых квадрантов, м

    routes = []
    for rel in raw["relations"]:
        t = rel.get("tags") or {}
        path = []
        stops = []
        for mb in rel.get("members") or []:
            role = str(mb.get("role") or "")
            if mb["type"] == "way" and mb.get("geometry"):
                for g in mb["geometry"]:
                    p = to_xy(g["lat"], g["lon"])
                    if not path or math.dist(path[-1], p) > 1.0:
                        path.append(p)
            elif mb["type"] == "node" and role.startswith("stop"):
                st = tags.get(str(mb["ref"])) or {}
                name = st.get("name") or st.get("local_ref") or ""
                stops.append({"n": name, "x": round((mb["lon"] - lon0) * kx, 1),
                              "y": round((mb["lat"] - lat0) * ky, 1), "r": role})
        if len(path) < 2 or not stops:
            continue
        path = simplify(path, 3.0)

        length = sum(math.dist(path[i], path[i + 1]) for i in range(len(path) - 1))
        in_area = sum(1 for s in stops
                      if bbox_map[0] < s["x"] < bbox_map[2] and bbox_map[1] < s["y"] < bbox_map[3])
        routes.append({
            "id": rel["id"],
            "ref": t.get("ref", ""),
            "name": t.get("name", ""),
            "from": t.get("from", ""),
            "to": t.get("to", ""),
            "operator": t.get("operator", ""),
            "length": round(length),
            "path": path,
            "stops": stops,
            "inArea": in_area,
        })

    routes.sort(key=lambda r: (r["ref"], r["id"]))
    doc = {"meta": {"source": "OpenStreetMap, ODbL", "origin": [lat0, lon0],
                    "count": len(routes), "bbox": list(BBOX)}, "routes": routes}
    json.dump(doc, open(OUT, "w"), separators=(",", ":"), ensure_ascii=False)

    print(f"\n{OUT}: {os.path.getsize(OUT) // 1024} КБ, маршрутов {len(routes)}")
    print(f"{'№':>4} {'направление':<44} {'км':>5} {'остановок':>9} {'в зоне':>7}")
    for r in routes:
        print(f"{r['ref']:>4} {(r['from'][:20] + ' → ' + r['to'][:20]):<44} "
              f"{r['length'] / 1000:5.1f} {len(r['stops']):>9} {r['inArea']:>7}")


if __name__ == "__main__":
    main()
