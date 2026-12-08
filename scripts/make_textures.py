"""Процедурные бесшовные текстуры для карты — версия 2 (1024 px + карты нормалей).

Модуль фасада  3 × 3 м  (1024 px → 341 px/м)
Модуль покрытий 8 × 8 м (1024 px → 128 px/м)
Бордюр: модуль 2 м вдоль, 0.4 м поперёк.
Результат: web/tex/*.png (+ *_n.png — карты нормалей)
"""
import math, os, random
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

OUT = "web/tex"
os.makedirs(OUT, exist_ok=True)


# ------------------------------------------------------------------ шум
def _lattice(gh, gw, seed):
    r = np.random.default_rng(seed)
    return r.random((gh, gw)).astype(np.float32)


def _upscale(g, h, w):
    """Периодическая (бесшовная) бикубическая-ish интерполяция решётки."""
    gh, gw = g.shape
    ys = np.linspace(0, gh, h, endpoint=False)
    xs = np.linspace(0, gw, w, endpoint=False)
    y0 = np.floor(ys).astype(int); x0 = np.floor(xs).astype(int)
    fy = ys - y0; fx = xs - x0
    fy = (1 - np.cos(fy * np.pi)) / 2
    fx = (1 - np.cos(fx * np.pi)) / 2
    y1 = (y0 + 1) % gh; x1 = (x0 + 1) % gw
    a = g[np.ix_(y0, x0)] * (1 - fx)[None, :] + g[np.ix_(y0, x1)] * fx[None, :]
    b = g[np.ix_(y1, x0)] * (1 - fx)[None, :] + g[np.ix_(y1, x1)] * fx[None, :]
    return a * (1 - fy)[:, None] + b * fy[:, None]


def fbm(h, w, base=8, octaves=5, seed=1, persistence=0.55):
    out = np.zeros((h, w), np.float32)
    amp, tot = 1.0, 0.0
    for i in range(octaves):
        out += amp * _upscale(_lattice(base * 2 ** i, base * 2 ** i, seed + i * 131), h, w)
        tot += amp
        amp *= persistence
    out /= tot
    lo, hi = out.min(), out.max()
    return (out - lo) / max(1e-6, hi - lo)


def normal_map(height, strength=2.2):
    """Карта нормалей из карты высот (Y вверх, как в three.js/Godot)."""
    gy, gx = np.gradient(height.astype(np.float32))
    nx = -gx * strength
    ny = gy * strength
    nz = np.ones_like(height, dtype=np.float32)
    l = np.sqrt(nx * nx + ny * ny + nz * nz)
    rgb = np.stack([nx / l, ny / l, nz / l], -1) * 0.5 + 0.5
    return Image.fromarray(np.clip(rgb * 255, 0, 255).astype(np.uint8))


def save(img, name):
    img.convert("RGB").save(os.path.join(OUT, name + ".png"), optimize=True)


def save_pair(rgb, height, name, strength=2.2):
    save(rgb, name)
    normal_map(height, strength).save(os.path.join(OUT, name + "_n.png"), optimize=True)


def colorize(r, g, b, mod):
    """mod: (S,S) множитель яркости (1.0 = базовый цвет)."""
    a = np.stack([np.full_like(mod, r), np.full_like(mod, g), np.full_like(mod, b)], -1)
    return a * mod[..., None]


def to_img(arr):
    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))


def wrap_blur(img, rad=1.0):
    a = np.asarray(img.convert("RGB"), dtype=np.float32)
    p = 12
    t = np.concatenate([a[-p:], a, a[:p]], 0)
    t = np.concatenate([t[:, -p:], t, t[:, :p]], 1)
    im = Image.fromarray(np.clip(t, 0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(rad))
    return np.asarray(im)[p:-p, p:-p].astype(np.float32)


# ------------------------------------------------------------- покрытия
def asphalt(S=1024):
    big = fbm(S, S, base=3, octaves=4, seed=11)
    mid = fbm(S, S, base=24, octaves=3, seed=12)
    fine = fbm(S, S, base=160, octaves=2, seed=13)
    r = np.random.default_rng(14)
    grain = r.random((S, S)).astype(np.float32)
    bright_dots = (r.random((S, S)) > 0.982).astype(np.float32)
    dark_dots = (r.random((S, S)) < 0.012).astype(np.float32)

    lum = 0.62 + 0.16 * big + 0.07 * mid + 0.05 * (fine - 0.5)
    lum += (grain - 0.5) * 0.10
    lum += bright_dots * 0.30 - dark_dots * 0.16
    lum = np.clip(lum, 0.12, 1.5)

    rgb = colorize(96, 97, 100, lum)
    rgb[..., 2] *= 1.02
    img = to_img(rgb)
    d = ImageDraw.Draw(img)
    # трещины
    rr = random.Random(21)
    for _ in range(7):
        x, y = rr.randrange(S), rr.randrange(S)
        pts = [(x, y)]
        ang = rr.uniform(0, 6.28)
        for _ in range(28):
            ang += rr.uniform(-0.55, 0.55)
            x += math.cos(ang) * rr.uniform(6, 15)
            y += math.sin(ang) * rr.uniform(6, 15)
            pts.append((x % S, y % S))
        d.line(pts, fill=(58, 58, 60), width=rr.choice([2, 2, 3]), joint="curve")
        d.line([(px + 1, py + 1) for px, py in pts], fill=(132, 132, 134), width=1, joint="curve")
    # битумные швы
    for _ in range(2):
        y = rr.randrange(S)
        d.line([(0, y), (S, y + rr.randint(-6, 6))], fill=(74, 74, 76), width=4)
    # масляные пятна
    for _ in range(6):
        x, y = rr.randrange(S), rr.randrange(S)
        w, h = rr.randint(40, 120), rr.randint(30, 90)
        d.ellipse([x - w, y - h, x + w, y + h], fill=(72, 72, 75))
    img = Image.fromarray(np.clip(wrap_blur(img, 0.7), 0, 255).astype(np.uint8))
    hmap = fine * 0.6 + grain * 0.4 + bright_dots * 0.5
    save_pair(img, hmap, "asphalt", 1.8)


def paving(S=1024):
    """Тротуарная плитка 0.5 × 0.5 м: 16 плиток на 8 м."""
    n = 16
    cell = S // n
    r = np.random.default_rng(31)
    tone = r.random((n, n)).astype(np.float32)
    base = np.zeros((S, S), np.float32)
    height = np.zeros((S, S), np.float32)
    for j in range(n):
        for i in range(n):
            v = 0.80 + 0.24 * tone[j, i]
            y0, x0 = j * cell, i * cell
            base[y0:y0 + cell, x0:x0 + cell] = v
            height[y0:y0 + cell, x0:x0 + cell] = 1.0
    # фаски и швы
    fade = np.linspace(0, 1, 10)
    for k, f in enumerate(fade):
        height[:, k::cell] *= (0.45 + 0.55 * f)
        height[k::cell, :] *= (0.45 + 0.55 * f)
    joints = (height < 0.85).astype(np.float32)

    mid = fbm(S, S, base=48, octaves=3, seed=32)
    fine = fbm(S, S, base=200, octaves=2, seed=33)
    lum = base * (0.92 + 0.16 * mid) + 0.03 * (fine - 0.5)
    lum -= joints * 0.22
    lum = np.clip(lum, 0.15, 1.4)

    rgb = colorize(168, 162, 150, lum)
    # песок в швах и мох
    rgb[..., 0] += joints * 6
    rgb[..., 1] += joints * 4
    # загрязнения
    dirt = np.clip(fbm(S, S, base=6, octaves=3, seed=34) - 0.55, 0, 1) * 2.2
    rgb *= (1.0 - 0.22 * dirt[..., None])
    # мох в стыках
    moss = (joints * np.clip(fbm(S, S, base=40, octaves=2, seed=35) - 0.45, 0, 1) * 4.0)
    rgb[..., 1] += moss * 26
    rgb[..., 0] -= moss * 6
    rgb *= 1.14
    img = Image.fromarray(np.clip(wrap_blur(to_img(rgb), 0.6), 0, 255).astype(np.uint8))
    save_pair(img, height, "paving", 2.6)


def curb(S=512):
    """Бордюрный камень: 2 м вдоль (u), 0.4 м поперёк (v)."""
    height = np.full((S, S), 1.0, np.float32)
    r = np.random.default_rng(41)
    base = np.zeros((S, S), np.float32)
    for k in range(2):
        x0 = k * S // 2
        base[:, x0:x0 + S // 2] = 0.9 + 0.12 * r.random()
        height[:, x0:x0 + 4] = 0.35
    # скос к нижней кромке (v)
    v = np.linspace(0, 1, S)[:, None]
    base *= (1.02 - 0.18 * v)
    height *= (1.0 - 0.5 * v)
    mid = fbm(S, S, base=32, octaves=3, seed=42)
    fine = fbm(S, S, base=180, octaves=2, seed=43)
    lum = base * (0.93 + 0.12 * mid) + 0.04 * (fine - 0.5)
    lum = np.clip(lum, 0.2, 1.3)
    rgb = colorize(176, 172, 164, lum)
    rgb[..., 2] *= 1.01
    img = Image.fromarray(np.clip(wrap_blur(to_img(rgb), 0.5), 0, 255).astype(np.uint8))
    save_pair(img, height, "curb", 2.2)


def concrete(S=1024):
    big = fbm(S, S, base=5, octaves=4, seed=51)
    mid = fbm(S, S, base=40, octaves=3, seed=52)
    fine = fbm(S, S, base=200, octaves=2, seed=53)
    r = np.random.default_rng(54)
    grain = r.random((S, S)).astype(np.float32)
    lum = 0.92 + 0.12 * big + 0.06 * (mid - 0.5) + 0.05 * (grain - 0.5)
    stains = np.clip(fbm(S, S, base=4, octaves=3, seed=55) - 0.58, 0, 1) * 2.0
    lum -= stains * 0.16
    lum = np.clip(lum, 0.35, 1.35)
    rgb = colorize(176, 174, 166, lum)
    img = to_img(rgb)
    d = ImageDraw.Draw(img)
    rr = random.Random(56)
    for y in range(0, S, S // 2):          # деформационные швы через 4 м
        d.line([(0, y), (S, y)], fill=(126, 124, 118), width=3)
        d.line([(0, y + 3), (S, y + 3)], fill=(196, 194, 186), width=1)
    for _ in range(5):
        x, y = rr.randrange(S), rr.randrange(S)
        pts = [(x, y)]
        ang = rr.uniform(0, 6.28)
        for _ in range(22):
            ang += rr.uniform(-0.5, 0.5)
            x += math.cos(ang) * rr.uniform(5, 12)
            y += math.sin(ang) * rr.uniform(5, 12)
            pts.append((x % S, y % S))
        d.line(pts, fill=(122, 120, 116), width=2, joint="curve")
    img = Image.fromarray(np.clip(wrap_blur(img, 0.6), 0, 255).astype(np.uint8))
    save_pair(img, fine * 0.7 + grain * 0.3, "concrete", 1.4)


def grass(S=1024):
    clump = fbm(S, S, base=6, octaves=5, seed=61)
    tuft = fbm(S, S, base=48, octaves=4, seed=62)
    fine = fbm(S, S, base=220, octaves=2, seed=63)
    dry = np.clip(fbm(S, S, base=3, octaves=3, seed=64) - 0.58, 0, 1) * 2.4

    lum = 0.55 + 0.45 * clump + 0.18 * (tuft - 0.5) + 0.10 * (fine - 0.5)
    lum = np.clip(lum, 0.25, 1.5)
    rgb = np.zeros((S, S, 3), np.float32)
    rgb[..., 0] = 74 * lum + 26 * tuft
    rgb[..., 1] = 104 * lum + 20 * tuft
    rgb[..., 2] = 52 * lum
    # выгоревшие участки
    rgb[..., 0] += dry * 58
    rgb[..., 1] += dry * 44
    rgb[..., 2] += dry * 14
    img = to_img(rgb)
    d = ImageDraw.Draw(img)
    rr = random.Random(65)
    # травинки
    for _ in range(14000):
        x, y = rr.randrange(S), rr.randrange(S)
        l = rr.randint(3, 9)
        a = rr.uniform(-0.6, 0.6) + math.pi / 2
        x2 = int(x + math.cos(a) * l)
        y2 = int(y - math.sin(a) * l)
        c = (rr.randint(58, 118), rr.randint(96, 158), rr.randint(38, 84))
        d.line([(x, y), (x2, y2)], fill=c, width=1)
    arr = np.asarray(img, dtype=np.float32) * 1.48
    _m = arr.mean(axis=2, keepdims=True)
    arr = _m + (arr - _m) * 0.80          # десатурация к серо-зелёному
    arr[..., 1] *= 1.04
    img = Image.fromarray(np.clip(np.asarray(wrap_blur(Image.fromarray(
        np.clip(arr, 0, 255).astype(np.uint8)), 0.55), np.float32), 0, 255).astype(np.uint8))
    save_pair(img, fine * 0.6 + tuft * 0.4, "grass", 2.4)


def dirt(S=1024):
    big = fbm(S, S, base=4, octaves=4, seed=71)
    mid = fbm(S, S, base=36, octaves=3, seed=72)
    r = np.random.default_rng(73)
    pebbles = (r.random((S, S)) > 0.975).astype(np.float32)
    lum = 0.7 + 0.3 * big + 0.14 * (mid - 0.5) + pebbles * 0.28
    lum = np.clip(lum, 0.3, 1.5)
    rgb = colorize(146, 126, 100, lum)
    img = Image.fromarray(np.clip(wrap_blur(to_img(rgb), 0.7), 0, 255).astype(np.uint8))
    save_pair(img, mid * 0.6 + pebbles * 0.4, "dirt", 1.8)


def roof_flat(S=1024):
    big = fbm(S, S, base=5, octaves=4, seed=81)
    mid = fbm(S, S, base=40, octaves=3, seed=82)
    r = np.random.default_rng(83)
    gravel = (r.random((S, S)) > 0.955).astype(np.float32)
    lum = 0.78 + 0.22 * big + 0.12 * (mid - 0.5) + gravel * 0.22
    wet = np.clip(fbm(S, S, base=3, octaves=3, seed=84) - 0.6, 0, 1) * 2.0
    lum -= wet * 0.18
    lum = np.clip(lum, 0.3, 1.35)
    rgb = colorize(120, 120, 116, lum)
    img = to_img(rgb)
    d = ImageDraw.Draw(img)
    rr = random.Random(85)
    for y in range(0, S, S // 3):
        d.line([(0, y), (S, y)], fill=(96, 96, 92), width=3)
    for _ in range(10):
        x, y = rr.randrange(S), rr.randrange(S)
        w, h = rr.randint(30, 110), rr.randint(20, 80)
        d.rectangle([x, y, x + w, y + h], fill=(108, 108, 104))
    img = Image.fromarray(np.clip(wrap_blur(img, 0.6), 0, 255).astype(np.uint8))
    save_pair(img, gravel * 0.5 + mid * 0.5, "roof_flat", 1.6)


def roof_metal(S=512):
    n = 16
    cell = S // n
    x = np.arange(S)
    wave = (np.cos(x / cell * 2 * math.pi) * 0.5 + 0.5)
    lum = 0.75 + 0.22 * wave[None, :] + 0.10 * (fbm(S, S, base=32, octaves=2, seed=91) - 0.5)
    rgb = colorize(136, 140, 144, np.clip(lum, 0.3, 1.3))
    img = Image.fromarray(np.clip(wrap_blur(to_img(rgb), 0.5), 0, 255).astype(np.uint8))
    save_pair(img, np.tile(wave[None, :], (S, 1)), "roof_metal", 2.4)


def water_normal(S=512):
    a = fbm(S, S, base=6, octaves=4, seed=101)
    b = fbm(S, S, base=6, octaves=4, seed=102)
    h = (a + b) * 0.5
    normal_map(h, 3.2).save(os.path.join(OUT, "water_normal.png"), optimize=True)


# --------------------------------------------------------------- фасады
WALL = (198, 190, 176)
GLASS = (58, 72, 86)
FRAME = (242, 242, 236)


def draw_window(d, px, box, glass, frame, seed, blinds=False):
    """Окно с откосом, рамой, импостами, бликом и подоконником."""
    x0, y0, x1, y1 = box
    rr = random.Random(seed)
    # откос (тень по периметру)
    d.rectangle([x0 - 6, y0 - 6, x1 + 6, y1 + 6], fill=(150, 146, 138))
    d.rectangle([x0 - 3, y0 - 3, x1 + 3, y1 + 3], fill=(176, 172, 162))
    d.rectangle([x0, y0, x1, y1], fill=glass)
    # отражение неба полосой
    h = y1 - y0
    for i in range(h):
        t = i / max(1, h)
        g = int(26 * math.sin(t * 3.0) * (1 - t) + 14 * t)
        d.line([(x0, y0 + i), (x1, y0 + i)],
               fill=tuple(min(255, glass[k] + g) for k in range(3)))
    # шторы/жалюзи
    if blinds and rr.random() < 0.55:
        top = y0 + int(h * rr.uniform(0.1, 0.5))
        for y in range(y0, top, 4):
            d.line([(x0 + 1, y), (x1 - 1, y)], fill=(206, 204, 196), width=2)
    fw = max(3, int(px * 0.055))
    d.rectangle([x0, y0, x1, y1], outline=frame, width=fw)
    d.line([((x0 + x1) // 2, y0), ((x0 + x1) // 2, y1)], fill=frame, width=fw)
    d.line([(x0, (y0 + y1) // 2), (x1, (y0 + y1) // 2)], fill=frame, width=max(2, fw - 1))
    # подоконник и тень под ним
    d.rectangle([x0 - 8, y1 + 3, x1 + 8, y1 + 9], fill=(230, 226, 216))
    d.rectangle([x0 - 8, y1 + 9, x1 + 8, y1 + 13], fill=(148, 144, 134))


def facade(kind="panel", wall=WALL, glass=GLASS, frame=FRAME, brick=None, siding=False,
           bay=1.0, balcony=False, ribbon=False, storefront=False, size=1024, seed=3):
    S = size
    px = S / 3.0
    big = fbm(S, S, base=4, octaves=4, seed=seed)
    mid = fbm(S, S, base=28, octaves=3, seed=seed + 1)
    lum = 0.93 + 0.10 * (big - 0.5) + 0.05 * (mid - 0.5)
    rgb = np.stack([np.full((S, S), wall[0], np.float32),
                    np.full((S, S), wall[1], np.float32),
                    np.full((S, S), wall[2], np.float32)], -1) * lum[..., None]

    if brick:
        bc, mortar = brick
        bw, bh = int(0.25 * px), int(0.075 * px)     # 25 × 7.5 см
        yy, row = 0, 0
        r = np.random.default_rng(seed * 7 + 3)
        while yy < S:
            off = 0 if row % 2 == 0 else bw // 2
            xx = -bw + off
            while xx < S:
                tone = 0.9 + 0.2 * r.random()
                y0, y1 = max(0, yy), min(S, yy + bh - 1)
                x0, x1 = max(0, xx), min(S, xx + bw - 1)
                if x1 > x0 and y1 > y0:
                    rgb[y0:y1, x0:x1] = np.array(bc, np.float32) * tone
                xx += bw
            yy += bh
            row += 1
        # шов
        mortar_mask = np.zeros((S, S), np.float32)
        mortar_mask[::bh, :] = 1.0
        for x in range(0, S, bw):
            mortar_mask[:, x] = np.maximum(mortar_mask[:, x], 0.6)
        rgb = rgb * (1 - mortar_mask[..., None] * 0.55) + \
            np.array([196, 190, 180], np.float32) * (mortar_mask[..., None] * 0.55)
        rgb *= (0.96 + 0.08 * fbm(S, S, base=60, octaves=2, seed=seed + 2))[..., None]

    if siding:
        ph = int(0.22 * px)
        mask = np.zeros((S, S), np.float32)
        mask[::ph, :] = 1.0
        rgb *= (1 - 0.30 * mask)[..., None]
        rgb[:, :, :] += (np.zeros((S, 1, 3)) + 12)

    img = to_img(rgb)
    d = ImageDraw.Draw(img)

    # межэтажная плита + её тень
    slab = max(3, int(0.04 * px))
    d.rectangle([0, 0, S, slab], fill=(132, 128, 120))
    d.rectangle([0, slab, S, slab + max(2, slab // 2)], fill=(150, 146, 136))
    grad = Image.new("L", (1, int(0.10 * px)))
    for i in range(grad.height):
        grad.putpixel((0, i), int(70 * (1 - i / grad.height)))
    grad = grad.resize((S, int(0.10 * px)))
    img.paste(Image.new("RGB", grad.size, (0, 0, 0)), (0, slab + 1), grad)
    d = ImageDraw.Draw(img)

    # вертикальные швы панелей
    if kind in ("panel", "plaster"):
        for x in (0, S - 3):
            d.rectangle([x, 0, x + 3, S], fill=(140, 136, 128))

    if ribbon:      # ленточное остекление промзданий
        y0, y1 = int(1.1 * px), int(2.3 * px)
        d.rectangle([0, y0, S, y1], fill=glass)
        for x in range(0, S, int(0.75 * px)):
            d.line([(x, y0), (x, y1)], fill=frame, width=max(3, int(0.05 * px)))
        for y in (y0, y1):
            d.line([(0, y), (S, y)], fill=frame, width=max(3, int(0.05 * px)))
        # рамы с грязью под стеклом
        d.rectangle([0, y1, S, y1 + 6], fill=(120, 118, 112))
    elif storefront:      # первый этаж: витрины и вход
        y0 = int(0.45 * px)
        d.rectangle([int(0.08 * px), y0, int(2.92 * px), int(2.55 * px)], fill=(46, 52, 58))
        for i in range(3):
            x0 = int((0.12 + i * 0.93) * px)
            x1 = int(x0 + 0.86 * px)
            d.rectangle([x0, y0 + 8, x1, int(2.32 * px)], fill=(30, 36, 42))
            for k in range(8):
                yy = y0 + 8 + k * int((2.32 * px - y0) / 8)
                d.line([(x0 + 2, yy), (x1 - 2, yy)], fill=(58, 66, 74), width=2)
            d.rectangle([x0, y0 + 8, x1, int(2.32 * px)], outline=(196, 192, 182), width=4)
        # вывеска
        d.rectangle([int(0.10 * px), int(2.60 * px), int(2.90 * px), int(2.90 * px)],
                    fill=(58, 62, 70))
        d.rectangle([int(0.10 * px), int(2.60 * px), int(2.90 * px), int(2.90 * px)],
                    outline=(120, 124, 132), width=2)
        # дверь
        d.rectangle([int(1.30 * px), int(1.30 * px), int(1.70 * px), int(2.55 * px)],
                    fill=(38, 44, 50))
        d.rectangle([int(1.30 * px), int(1.30 * px), int(1.70 * px), int(2.55 * px)],
                    outline=(180, 176, 166), width=3)
    elif balcony:   # остеклённая лоджия на всю ширину модуля
        x0, x1 = int(0.10 * px), int(2.90 * px)
        y0, y1 = int(0.42 * px), int(2.55 * px)
        d.rectangle([x0, y0, x1, y1], fill=(96, 112, 124))
        for i in range(6):
            x = x0 + int(i * (x1 - x0) / 6)
            d.line([(x, y0), (x, y1)], fill=(206, 208, 202), width=4)
            d.line([(x + 4, y0), (x + 4, y1)], fill=(58, 68, 78), width=2)
        d.rectangle([x0, y0, x1, y0 + int(0.16 * px)], fill=(190, 192, 188))
        d.rectangle([x0, y1 - int(0.12 * px), x1, y1], fill=(150, 150, 146))
        d.line([(x0, y0), (x1, y0)], fill=(232, 230, 224), width=3)
        d.rectangle([x0 - 6, y1 + 4, x1 + 6, y1 + 12], fill=(176, 172, 162))
    else:
        ww = 1.5 * bay
        x0 = int((3.0 - ww) / 2 * px)
        x1 = int(x0 + ww * px)
        y0, y1 = int(0.95 * px), int(2.45 * px)
        draw_window(d, px, (x0, y0, x1, y1), glass, frame, seed * 13 + 1, blinds=True)
        # кондиционер под окном иногда
        if random.Random(seed * 31 + 5).random() < 0.28:
            ax0 = x1 - int(0.42 * px)
            ay0 = y1 + int(0.16 * px)
            d.rectangle([ax0, ay0, ax0 + int(0.42 * px), ay0 + int(0.26 * px)],
                        fill=(200, 200, 196))
            d.rectangle([ax0, ay0, ax0 + int(0.42 * px), ay0 + int(0.26 * px)],
                        outline=(150, 150, 146), width=2)
            d.line([(ax0 + 4, ay0 + 8), (ax0 + int(0.42 * px) - 4, ay0 + 8)],
                   fill=(168, 168, 164), width=2)

    # потёки грязи (вертикальные), снизу вверх
    arr = np.asarray(img, dtype=np.float32)
    streak = fbm(S, S, base=3, octaves=2, seed=seed + 9)
    streak = np.clip(streak - 0.62, 0, 1) * 2.6
    arr *= (1.0 - 0.10 * streak[..., None])
    # общий налёт времени
    arr *= (0.97 + 0.05 * fbm(S, S, base=8, octaves=3, seed=seed + 12))[..., None]
    img = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))
    img = Image.fromarray(np.clip(wrap_blur(img, 0.45), 0, 255).astype(np.uint8))
    return img


def modern_glass(S=1024):
    px = S / 3.0
    n = 6
    img = Image.new("RGB", (S, S), (44, 56, 68))
    d = ImageDraw.Draw(img)
    for j in range(n):
        for i in range(n):
            x0, y0 = int(i * S / n), int(j * S / n)
            x1, y1 = x0 + int(S / n), y0 + int(S / n)
            t = 0.5 + 0.5 * math.sin((i + j) * 1.7)
            c = (int(52 + 60 * t), int(70 + 66 * t), int(88 + 60 * t))
            d.rectangle([x0 + 3, y0 + 3, x1 - 3, y1 - 3], fill=c)
            d.line([(x0 + 6, y1 - 8), (x1 - 6, y0 + 8)], fill=(210, 220, 228), width=3)
    d.rectangle([0, 0, S, int(0.05 * px)], fill=(120, 128, 138))
    d.rectangle([0, S - int(0.05 * px), S, S], fill=(120, 128, 138))
    return Image.fromarray(np.clip(wrap_blur(img, 0.5), 0, 255).astype(np.uint8))


def tree_texture(size=512, seed=77, conifer=False):
    S = size
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    r = random.Random(seed)
    cx, cy = S / 2, S * 0.42
    if conifer:
        for i in range(34):
            yy = S * 0.06 + i * S * 0.026
            half = S * (0.045 + i * 0.0112)
            g = r.randint(82, 124)
            d.ellipse([cx - half, yy, cx + half, yy + S * 0.06],
                      fill=(max(0, g - 40), min(255, g + 10), max(0, g - 58), 255))
    else:
        for _ in range(320):
            a = r.uniform(0, math.tau)
            rad = r.uniform(0, S * 0.34)
            x = cx + math.cos(a) * rad * 1.05
            y = cy + math.sin(a) * rad * 0.92
            rr = r.uniform(S * 0.035, S * 0.10)
            g = r.randint(104, 172)
            d.ellipse([x - rr, y - rr, x + rr, y + rr],
                      fill=(max(0, g - 46), min(255, g + 8), max(0, g - 64), r.randint(190, 255)))
    d.rectangle([cx - S * 0.014, S * 0.56, cx + S * 0.014, S * 0.99],
                fill=(122, 100, 74, 255))
    return img.filter(ImageFilter.GaussianBlur(0.5))


# ------------------------------------------------------------------ main
FACADES = [
    ("facade_panel_grey", dict(kind="panel", wall=(176, 170, 158), seed=3)),
    ("facade_panel_beige", dict(kind="panel", wall=(200, 188, 166), seed=4)),
    ("facade_panel_white", dict(kind="panel", wall=(210, 208, 200), glass=(80, 94, 106), seed=5)),
    ("facade_panel_blue", dict(kind="panel", wall=(170, 180, 190), glass=(72, 88, 102), seed=13)),
    ("facade_panel_terra", dict(kind="panel", wall=(190, 158, 130), seed=14)),
    ("facade_panel_small", dict(kind="panel", wall=(188, 180, 166), glass=(70, 84, 96), bay=1.15, seed=16)),
    ("facade_brick_silicate", dict(kind="brick", wall=(206, 198, 182),
                                   brick=((214, 206, 190), (196, 190, 176)), seed=6)),
    ("facade_brick_red", dict(kind="brick", wall=(150, 96, 78),
                              brick=((162, 100, 80), (176, 158, 140)), seed=7)),
    ("facade_brick_yellow", dict(kind="brick", wall=(196, 176, 132),
                                 brick=((206, 186, 140), (186, 170, 140)), seed=15)),
    ("facade_plaster", dict(kind="plaster", wall=(206, 192, 168), glass=(60, 74, 88), seed=8)),
    ("facade_loggia", dict(kind="plaster", wall=(198, 182, 158), balcony=True, seed=9)),
    ("facade_industrial", dict(kind="industrial", wall=(152, 154, 152), ribbon=True, seed=10)),
    ("facade_house", dict(kind="house", wall=(196, 178, 150), siding=True,
                          glass=(72, 84, 92), seed=11)),
    ("facade_shopfront", dict(kind="plaster", wall=(176, 168, 156), storefront=True, seed=17)),
]


def build_one(name):
    if name == "asphalt":
        asphalt(1024)
    elif name == "paving":
        paving(1024)
    elif name == "curb":
        curb(512)
    elif name == "concrete":
        concrete(1024)
    elif name == "grass":
        grass(1024)
    elif name == "dirt":
        dirt(1024)
    elif name == "roof_flat":
        roof_flat(1024)
    elif name == "roof_metal":
        roof_metal(512)
    elif name == "water_normal":
        water_normal(512)
    elif name == "facade_modern_glass":
        save(modern_glass(), name)
    elif name == "tree":
        tree_texture(512).save(os.path.join(OUT, "tree.png"), optimize=True)
    elif name == "grass_winter":
        winterize("grass", 0.95, (240, 244, 250), seed=202, out_name="grass_winter")
    elif name == "asphalt_winter":
        winterize("asphalt", 0.92, (232, 238, 246), seed=203, out_name="asphalt_winter")
    elif name == "paving_winter":
        winterize("paving", 0.90, (236, 241, 249), seed=204, out_name="paving_winter")
    elif name == "roof_winter":
        winterize("roof_flat", 0.88, (236, 242, 250), seed=205, out_name="roof_winter")
    elif name == "snow":
        snow_pile(512)
    elif name.startswith("em_"):
        emissive_map(name[3:])
    elif name == "tree2":
        tree_texture(512, seed=91, conifer=True).save(os.path.join(OUT, "tree2.png"), optimize=True)
    else:
        for fname, kw in FACADES:
            if fname == name:
                save(facade(**kw), name)
                return
        raise SystemExit("неизвестная текстура: " + name)




# ------------------------------------------------------- зима и свет окон
def winterize(name, coverage=0.55, tint=(238, 242, 248), seed=201, out_name=None):
    """Снег поверх существующей текстуры: пятна, кромки, искры."""
    src = Image.open(os.path.join(OUT, name + ".png")).convert("RGB").resize((1024, 1024), Image.LANCZOS)
    a = np.asarray(src, dtype=np.float32)
    S = a.shape[0]
    n = fbm(S, S, base=5, octaves=4, seed=seed)
    # 0.55..1.0 — снег лежит почти везде, кое-где просвечивает основа
    mask = (coverage - 0.30 + 0.42 * np.clip(n * 1.5 - 0.2, 0, 1))
    mask = np.clip(mask, 0, 0.97)[..., None]
    snow = np.array(tint, np.float32)[None, None, :] * (0.93 + 0.10 * fbm(S, S, base=60, octaves=2, seed=seed + 1))[..., None]
    out = a * (1 - mask) + snow * mask
    # искры
    r = np.random.default_rng(seed)
    sp = (r.random((S, S)) > 0.9993)
    out[sp] = 250
    img = Image.fromarray(np.clip(wrap_blur(to_img(out), 0.4), 0, 255).astype(np.uint8))
    save_pair(img, fbm(S, S, base=8, octaves=3, seed=seed + 2) * 0.6 + mask[..., 0] * 0.4,
              out_name or name, 1.6)


def emissive_map(name, warm=(255, 208, 150), seed=301):
    """Светящиеся окна: цельные окна, мягкое свечение, разные «шторы»."""
    from scipy import ndimage
    src = Image.open(os.path.join(OUT, name + ".png")).convert("RGB")
    a = np.asarray(src, dtype=np.float32) / 255.0
    lum = a.mean(axis=2)
    S = a.shape[0]
    win = (lum < 0.52)
    win = ndimage.binary_closing(win, np.ones((7, 7)))
    win = ndimage.binary_fill_holes(win)
    if win.mean() < 0.005:          # окон нет (глухая стена) — пустая карта
        Image.fromarray(np.zeros((S, S, 3), np.uint8)).save(
            os.path.join(OUT, name + "_em.png"), optimize=True)
        return
    m = ndimage.gaussian_filter(win.astype(np.float32), 2.0)
    m = np.clip(m * 1.15, 0, 1)
    # «шторы»: одна половина окна горит ярче — читается как жилой дом
    yy = np.linspace(0, 1, S, dtype=np.float32)[:, None]
    curtain = 0.55 + 0.45 * np.clip((yy - 0.5) * 3.0, 0, 1) * fbm(S, S, base=3, octaves=2, seed=seed)[...]
    rng = np.random.default_rng(seed)
    tint = 0.90 + 0.20 * rng.random()
    cool = np.zeros((S, S), np.float32)
    for k in range(3):              # редкие «холодные» этажи
        y0 = int(rng.random() * S)
        cool[y0:y0 + 96, :] = 1.0
    cool = ndimage.gaussian_filter(cool, 3.0)
    rr = (warm[0] * (1 - cool) + 214 * cool) * curtain * tint
    gg = (warm[1] * (1 - cool) + 232 * cool) * curtain * tint
    bb = (warm[2] * (1 - cool) + 252 * cool) * curtain * tint
    out = np.stack([rr, gg, bb], -1) * m[..., None]
    Image.fromarray(np.clip(out, 0, 255).astype(np.uint8)).save(
        os.path.join(OUT, name + "_em.png"), optimize=True)


def snow_pile(S=512):
    """Сугроб: мягкая белая поверхность с неровностями."""
    n = fbm(S, S, base=6, octaves=4, seed=211)
    lum = 0.86 + 0.14 * n
    rgb = colorize(232, 238, 246, lum)
    img = Image.fromarray(np.clip(wrap_blur(to_img(rgb), 0.8), 0, 255).astype(np.uint8))
    save_pair(img, n, "snow", 1.4)

TASKS = ["asphalt", "paving", "curb", "concrete", "grass", "dirt", "roof_flat",
         "roof_metal", "water_normal", "facade_modern_glass", "tree", "tree2"] + \
        [f for f, _ in FACADES] + \
        ["grass_winter", "asphalt_winter", "paving_winter", "roof_winter", "snow"] + \
        ["em_" + f for f, _ in FACADES] + ["em_facade_modern_glass"]


def main():
    import subprocess, sys
    for name in TASKS:
        subprocess.run([sys.executable, os.path.abspath(__file__), "--one", name], check=True)
        print("  ok:", name)
    files = sorted(os.listdir(OUT))
    print("готово:", len(files), "файлов,", round(sum(os.path.getsize(os.path.join(OUT, f))
                                                      for f in files) / 1048576, 1), "МБ")


if __name__ == "__main__":
    import sys
    if len(sys.argv) > 2 and sys.argv[1] == "--one":
        build_one(sys.argv[2])
    else:
        main()
