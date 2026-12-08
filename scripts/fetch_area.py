"""Загрузка OSM-данных для участка (bbox) через Overpass API.

Использование:
    python3 scripts/fetch_area.py <имя> <south> <west> <north> <east> [--split N]
"""
import sys, json, time
sys.path.insert(0, "scripts")
from ovp import query

TAGS = """
  way["building"]({bb});
  relation["building"]({bb});
  way["building:part"]({bb});
  way["highway"]({bb});
  way["railway"~"^(rail|light_rail|tram|narrow_gauge|preserved)$"]({bb});
  way["waterway"]({bb});
  way["natural"~"^(water|wood|scrub|grassland|beach|sand|ridge|cliff)$"]({bb});
  relation["natural"~"^(water|wood)$"]({bb});
  way["landuse"]({bb});
  relation["landuse"]({bb});
  way["leisure"~"^(park|pitch|garden|playground|nature_reserve|golf_course|stadium|common|track)$"]({bb});
  relation["leisure"~"^(park|nature_reserve|golf_course|stadium)$"]({bb});
  way["amenity"~"^(parking|school|hospital|university|college|kindergarten)$"]({bb});
  relation["amenity"~"^(school|hospital|university|college|parking)$"]({bb});
  way["man_made"~"^(pier|bridge|reservoir_covered|storage_tank|silo|tower|water_tower)$"]({bb});
  way["aeroway"~"^(runway|taxiway|apron|helipad)$"]({bb});
  way["barrier"~"^(wall|city_wall)$"]({bb});
  node["public_transport"="platform"]({bb});
  way["public_transport"="platform"]({bb});
  node["highway"="bus_stop"]({bb});
  node["railway"="tram_stop"]({bb});
  node["public_transport"="stop_position"]({bb});
"""

def q(s, w, n, e):
    bb = f"{s},{w},{n},{e}"
    return ("[out:json][timeout:600];\n(\n" + TAGS.replace("{bb}", bb) +
            ");\nout geom;")

def main():
    name, s, w, n, e = sys.argv[1], *map(float, sys.argv[2:6])
    split = 1
    if "--split" in sys.argv:
        split = int(sys.argv[sys.argv.index("--split") + 1])

    elements = []
    dlat = (n - s) / split
    dlon = (e - w) / split
    for i in range(split):
        for j in range(split):
            ss, ww = s + i * dlat, w + j * dlon
            nn, ee = ss + dlat, ww + dlon
            doc = query(q(ss, ww, nn, ee))
            els = doc.get("elements", [])
            elements.extend(els)
            print(f"  tile {i+1}x{j+1}/{split}x{split}: {len(els)} elements", flush=True)
            time.sleep(3)

    # дедупликация по (type,id)
    seen, uniq = set(), []
    for el in elements:
        k = (el["type"], el["id"])
        if k in seen:
            continue
        seen.add(k)
        uniq.append(el)

    out = f"data/{name}_raw.json"
    json.dump({"query_bbox": [s, w, n, e], "elements": uniq}, open(out, "w"))
    print(f"{len(uniq)} unique elements -> {out}")

if __name__ == "__main__":
    main()
