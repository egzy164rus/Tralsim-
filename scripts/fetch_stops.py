"""Загрузка остановок общественного транспорта (OSM) и вшивание их в map.json.

Использование: python3 scripts/fetch_stops.py
"""
import json, math, os, time, requests

OVP = ["https://overpass.kumi.systems/api/interpreter",
       "https://overpass-api.de/api/interpreter",
       "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
       "https://overpass.osm.ch/api/interpreter"]

def q(s, w, n, e):
    bb = f"{s},{w},{n},{e}"
    return ("[out:json][timeout:180];\n(\n"
            f'  node["public_transport"~"^(platform|stop_position)$"]({bb});\n'
            f'  node["highway"="bus_stop"]({bb});\n'
            f'  node["railway"="tram_stop"]({bb});\n'
            ");\nout body;\n")

def fetch(s, w, n, e):
    last = None
    for i in range(6):
        for url in OVP:
            try:
                r = requests.post(url, data={"data": q(s, w, n, e)}, timeout=200,
                                  headers={"User-Agent": "citymap/1.0 (OSM stops)"})
                if r.status_code == 200:
                    try:
                        d = r.json()
                    except Exception:
                        last = f"{url}: non-json"
                        continue
                    els = d.get("elements") or []
                    if els:
                        return els
                    last = f"{url}: пусто"
                else:
                    last = f"{url}: HTTP {r.status_code}"
            except Exception as ex:
                last = f"{url}: {repr(ex)[:90]}"
            time.sleep(1.5)
        time.sleep(3 * (i + 1))
    raise SystemExit("остановки не загрузились: " + str(last))

def inject(path, els):
    doc = json.load(open(path))
    lat0, lon0 = doc["meta"]["origin"]
    kx = 6378137.0 * math.pi / 180 * math.cos(math.radians(lat0))
    ky = 6378137.0 * math.pi / 180
    stops, seen = [], set()
    for el in els:
        la, lo = el.get("lat"), el.get("lon")
        if la is None or lo is None:
            continue
        t = el.get("tags") or {}
        x = (lo - lon0) * kx
        y = (la - lat0) * ky
        key = (round(x / 12), round(y / 12))
        if key in seen:
            continue
        seen.add(key)
        kind = "tram" if t.get("railway") == "tram_stop" else ("bus" if t.get("highway") == "bus_stop" else "platform")
        stops.append({"x": round(x, 1), "y": round(y, 1), "k": kind,
                      "n": (t.get("name") or "")[:48]})
    doc["meta"]["stops"] = stops
    json.dump(doc, open(path, "w"), separators=(",", ":"))
    print(f"{path}: остановок {len(stops)}")

def main():
    for path, name in (("web/map.json", "district"), ("web/map_north.json", "north")):
        if not os.path.exists(path):
            continue
        doc = json.load(open(path))
        s, w, n, e = doc["meta"]["bbox"]
        els = fetch(s, w, n, e)
        print(name, "получено", len(els))
        inject(path, els)

if __name__ == "__main__":
    main()
