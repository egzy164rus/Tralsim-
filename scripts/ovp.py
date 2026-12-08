import requests, json, sys, time

OVP = ["https://maps.mail.ru/osm/tools/overpass/api/interpreter",
       "https://overpass.osm.ch/api/interpreter",
       "https://overpass.osm.jp/api/interpreter",
       "https://overpass-api.de/api/interpreter",
       "https://overpass.kumi.systems/api/interpreter"]

def query(q, tries=4):
    last = None
    for i in range(tries):
        for url in OVP:
            try:
                r = requests.post(url, data={"data": q}, timeout=600,
                                  headers={"User-Agent": "citymap/1.0 (OSM data export)"})
                if r.status_code == 200:
                    try:
                        d = r.json()
                    except Exception:
                        last = f"{url}: non-JSON ({r.text[:80]!r})"
                        continue
                    if "elements" in d:
                        return d
                    last = f"{url}: no elements key / remark={d.get('remark')}"
                else:
                    last = f"{url}: HTTP {r.status_code}"
            except Exception as e:
                last = f"{url}: {repr(e)[:120]}"
            time.sleep(1)
        time.sleep(2 * (i + 1))
    raise SystemExit("overpass failed: " + str(last))

if __name__ == "__main__":
    q = sys.stdin.read()
    d = query(q)
    json.dump(d, open(sys.argv[1], "w"))
    print(len(d.get("elements", [])), "elements ->", sys.argv[1])
