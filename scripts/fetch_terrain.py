"""Высоты рельефа: SRTM 30 м (тайлы Mapzen elevation-tiles-prod) → web/terrain.json.

Зачем: карта сейчас плоская, а Челябинск стоит на склоне к Миассу и бору —
без высот дороги и дома «висят» на одной плоскости.

Использование:
    python3 scripts/fetch_terrain.py                # скачать тайл и собрать сетку
    python3 scripts/fetch_terrain.py --step 25      # шаг сетки в метрах

Вход:  публичный тайл N55E061.hgt.gz (SRTM 1°×1°, 3601×3601, 30 м)
Выход: web/terrain.json — сетка высот в координатах карты (метры, от самой низкой точки)
"""
import gzip
import json
import math
import os
import struct
import sys

import numpy as np

TILE = "data/N55E061.hgt.gz"
URL = "https://s3.amazonaws.com/elevation-tiles-prod/skadi/N55/N55E061.hgt.gz"
LAT_TILE, LON_TILE = 55.0, 61.0          # юго-западный угол тайла
SIZE = 3601                              # узлов на сторону (30 м)
STEP_DEG = 1.0 / (SIZE - 1)


def ensure_tile():
    if os.path.exists(TILE):
        return
    import requests
    os.makedirs("data", exist_ok=True)
    print("скачиваю тайл высот:", URL)
    r = requests.get(URL, timeout=(10, 300), stream=True, headers={"User-Agent": "citymap/1.0"})
    r.raise_for_status()
    with open(TILE, "wb") as f:
        for chunk in r.iter_content(1 << 20):
            f.write(chunk)
    print("готово:", os.path.getsize(TILE), "байт")


def load_hgt():
    ensure_tile()
    raw = gzip.open(TILE, "rb").read()
    expect = SIZE * SIZE * 2
    if len(raw) < expect:
        raise SystemExit(f"HGT неполный: {len(raw)} вместо {expect} байт")
    return np.frombuffer(raw[:expect], dtype=">i2").reshape(SIZE, SIZE)


def sample(hgt, lat, lon):
    """Билинейно по тайлу; строка 0 — северный край."""
    fy = (LAT_TILE + 1.0 - lat) * (SIZE - 1)
    fx = (lon - LON_TILE) * (SIZE - 1)
    fy = min(max(fy, 0.0), SIZE - 1.001)
    fx = min(max(fx, 0.0), SIZE - 1.001)
    y0, x0 = int(fy), int(fx)
    ty, tx = fy - y0, fx - x0
    h = (hgt[y0, x0] * (1 - tx) * (1 - ty) + hgt[y0, x0 + 1] * tx * (1 - ty)
         + hgt[y0 + 1, x0] * (1 - tx) * ty + hgt[y0 + 1, x0 + 1] * tx * ty)
    return float(h) if h > -1000 else 0.0     # -32768 = «нет данных»


def map_projection():
    """Как в build_map/export_gltf: локальные метры от origin основного квадранта."""
    main = json.load(open("web/map.json"))
    lat0, lon0 = main["meta"]["origin"]
    kx = 111320.0 * math.cos(math.radians(lat0))
    ky = 111320.0

    def bounds(doc):
        b = [1e18, 1e18, -1e18, -1e18]
        for k in ("roads", "buildings", "trolley", "tram", "green", "landuse"):
            for it in doc.get(k) or []:
                for x, y in it.get("p") or []:
                    b[0] = min(b[0], x); b[1] = min(b[1], y)
                    b[2] = max(b[2], x); b[3] = max(b[3], y)
        return b

    x0, y0, x1, y1 = bounds(main)
    # все районы карты (north + quadrants.json): маршруты уходят далеко за базовый район
    files = ["web/map_north.json"]
    try:
        for q in json.load(open("web/quadrants.json")):
            files.append("web/" + q["file"])
    except FileNotFoundError:
        pass
    for f in files:
        try:
            extra = json.load(open(f))
        except FileNotFoundError:
            continue
        dx = (extra["meta"]["origin"][1] - lon0) * kx
        dy = (extra["meta"]["origin"][0] - lat0) * ky
        ex0, ey0, ex1, ey1 = bounds(extra)
        x0 = min(x0, ex0 + dx); x1 = max(x1, ex1 + dx)
        y0 = min(y0, ey0 + dy); y1 = max(y1, ey1 + dy)
    return (lat0, lon0, kx, ky, x0 - 120, y0 - 120, x1 + 120, y1 + 120)


def main():
    step = 30.0
    if "--step" in sys.argv:
        step = float(sys.argv[sys.argv.index("--step") + 1])
    lat0, lon0, kx, ky, x0, y0, x1, y1 = map_projection()
    nx = int(round((x1 - x0) / step)) + 1
    ny = int(round((y1 - y0) / step)) + 1
    hgt = load_hgt()

    grid = np.zeros((ny, nx), dtype=np.float32)
    for j in range(ny):
        y = y0 + j * step
        lat = lat0 + y / ky
        for i in range(nx):
            x = x0 + i * step
            lon = lon0 + x / kx
            grid[j, i] = sample(hgt, lat, lon)

    # 1) медианный фильтр 3×3 — убирает одиночные выбросы SRTM (в городе их дают крыши)
    from numpy.lib.stride_tricks import sliding_window_view
    pad = np.pad(grid, 1, mode="edge")
    win = sliding_window_view(pad, (3, 3)).reshape(ny, nx, 9)
    grid = np.median(win, axis=2).astype(np.float32)
    # 2) лёгкое сглаживание (гауссиан с краевым продолжением, без «нулевых» краёв)
    from scipy.ndimage import gaussian_filter
    grid = gaussian_filter(grid, sigma=0.9, mode="nearest").astype(np.float32)
    grid = np.round(grid, 1)
    # 3) отсчёт от медианной высоты: большая часть города около нуля,
    #    бор выше, пойма Миасса ниже — камера и «нулевые» высоты слоёв остаются осмысленными
    base = float(np.median(grid))
    grid = grid - base

    out = {
        "origin": [round(x0, 1), round(y0, 1)],
        "step": step,
        "nx": nx,
        "ny": ny,
        "base": round(base, 1),
        "minH": float(grid.min()),
        "maxH": float(grid.max()),
        "data": [float(v) for v in grid.ravel()],
    }
    json.dump(out, open("web/terrain.json", "w"))
    slope_max = 0.0
    for j in range(1, ny):
        for i in range(1, nx):
            dx = abs(grid[j, i] - grid[j, i - 1]) / step
            dy = abs(grid[j, i] - grid[j - 1, i]) / step
            slope_max = max(slope_max, dx, dy)
    print(f"сетка {nx}×{ny} шаг {step:.0f} м, высоты {grid.min():.0f}…{grid.max():.0f} м относительно центра ({base:.0f} м абс.)")
    print(f"максимальный уклон {slope_max * 100:.1f} %, размер web/terrain.json {os.path.getsize('web/terrain.json') // 1024} КБ")


if __name__ == "__main__":
    main()
