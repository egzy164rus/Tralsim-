"""Сборка участка «под ключ»: bbox или ссылка Яндекс.Карт → web/map.json.

Примеры:
    python3 scripts/make_area.py demo --center 55.165,61.405 --size 3.0x2.4 --title "Калининский"
    python3 scripts/make_area.py demo --bbox 55.150,61.380,55.200,61.450
    python3 scripts/make_area.py demo --url "https://yandex.ru/maps/?ll=61.405%2C55.165&z=14" --size 4x3
"""
import re, sys, json, math, subprocess, pathlib

def parse_point(s):
    """Достаёт (lat, lon) из ссылки Яндекса или строки 'lat,lon' / 'lon,lat'."""
    s = s.strip()
    pats = [
        r"whatshere(?:\[point\])?=(-?\d+\.\d+)%?2?C(-?\d+\.\d+)",   # lon,lat
        r"[?&#]ll=(-?\d+\.\d+)(?:%2C|,)(-?\d+\.\d+)",                # lon,lat
        r"[?&#]pt=(-?\d+\.\d+)(?:%2C|,)(-?\d+\.\d+)",                # lon,lat
        r"@(-?\d+\.\d+),(-?\d+\.\d+)",                                # lon,lat
        r"^\s*(-?\d+\.\d+)\s*[,;\s]\s*(-?\d+\.\d+)\s*$",              # как есть
    ]
    for p in pats:
        m = re.search(p, s)
        if not m:
            continue
        a, b = float(m.group(1)), float(m.group(2))
        # эвристика: широта Челябинска ~55, долгота ~61
        if abs(a) > 40 and abs(b) < 80:
            return a, b            # это уже lat, lon
        return b, a                # пришло lon, lat
    raise SystemExit("не нашёл координаты в строке: " + s)

def bbox_from_center(lat, lon, wkm, hkm):
    dlat = hkm / 111.32 / 2
    dlon = wkm / (111.32 * math.cos(math.radians(lat))) / 2
    return (round(lat - dlat, 6), round(lon - dlon, 6),
            round(lat + dlat, 6), round(lon + dlon, 6))

def main():
    args = sys.argv[1:]
    name = args[0]
    title = None
    if "--title" in args:
        i = args.index("--title"); title = args[i + 1]; del args[i:i + 2]
    if "--bbox" in args:
        i = args.index("--bbox")
        s, w, n, e = map(float, args[i + 1].split(","))
    else:
        if "--center" in args:
            i = args.index("--center"); lat, lon = parse_point(args[i + 1])
        elif "--url" in args:
            i = args.index("--url"); lat, lon = parse_point(args[i + 1])
        else:
            raise SystemExit("нужен --bbox, --center или --url")
        size = "3x2.2"
        if "--size" in args:
            size = args[args.index("--size") + 1]
        wkm, hkm = (float(v.replace(",", ".")) for v in size.lower().split("x"))
        s, w, n, e = bbox_from_center(lat, lon, wkm, hkm)

    print(f"[1/3] участок {s},{w} … {n},{e}")
    subprocess.run([sys.executable, "scripts/fetch_area.py", name,
                    str(s), str(w), str(n), str(e)], check=True)
    print("[2/3] сборка слоёв")
    cmd = [sys.executable, "scripts/build_map.py", name]
    if title:
        cmd += ["--title", title]
    subprocess.run(cmd, check=True)
    print("[3/3] план-проверка")
    subprocess.run([sys.executable, "scripts/plot_plan.py", name], check=True,
                   env={"MPLCONFIGDIR": "/tmp/mpl", "PATH": "/usr/local/bin:/usr/bin:/bin"})
    print("готово: web/map.json + out/%s_plan.png" % name)

if __name__ == "__main__":
    main()
