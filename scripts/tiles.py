import math, os, sys, time
import requests
from io import BytesIO
from PIL import Image

def deg2num(lat, lon, z):
    n = 2 ** z
    x = int((lon + 180.0) / 360.0 * n)
    lat_r = math.radians(lat)
    y = int((1.0 - math.asinh(math.tan(lat_r)) / math.pi) / 2.0 * n)
    return x, y

def fetch(z, lat1, lon1, lat2, lon2, out):
    x0, y0 = deg2num(lat2, lon1, z)   # north-west
    x1, y1 = deg2num(lat1, lon2, z)   # south-east
    cols = x1 - x0 + 1
    rows = y1 - y0 + 1
    canvas = Image.new("RGB", (cols * 256, rows * 256), (240, 240, 240))
    sess = requests.Session()
    sess.headers.update({"User-Agent": "citymap-research/1.0 (map preview)"})
    ok = 0
    for yi, y in enumerate(range(y0, y1 + 1)):
        for xi, x in enumerate(range(x0, x1 + 1)):
            url = f"https://tile.openstreetmap.org/{z}/{x}/{y}.png"
            for attempt in range(3):
                try:
                    r = sess.get(url, timeout=30)
                    if r.status_code == 200:
                        canvas.paste(Image.open(BytesIO(r.content)).convert("RGB"),
                                     (xi * 256, yi * 256))
                        ok += 1
                        break
                    else:
                        print("HTTP", r.status_code, url, file=sys.stderr)
                except Exception as e:
                    print("ERR", repr(e)[:120], file=sys.stderr)
                time.sleep(1.5)
    canvas.save(out)
    print(f"{ok}/{cols*rows} tiles, {cols}x{rows} -> {out} ({canvas.size})")

if __name__ == "__main__":
    z = int(sys.argv[1])
    lat1, lon1, lat2, lon2 = map(float, sys.argv[2:6])
    fetch(z, lat1, lon1, lat2, lon2, sys.argv[6])
