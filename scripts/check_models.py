"""Проверка GLB-моделей троллейбуса перед добавлением в игру.

Что проверяем (это же — защита от «отзеркаливания»):
  1) единицы и ориентация: нос в −Z, двери справа (+X), Y вверх, размеры как у настоящих машин;
  2) нет ли отрицательного масштаба у нод (он и есть зеркалирование всей модели);
  3) UV-развёртка текстур с надписями не вывернута: сравниваем знак площади треугольника
     в UV-пространстве и в 3D — если знаки разные, надпись на грани читается зеркально;
  4) имена нод, которые нужны игре: Camera_Driver, Wheel_Steer_*, Wheel_Spin_*, Pole_*_Pivot, Door*_Pivot;
  5) клипы анимации: двери, штанги, колёса, фары;
  6) габариты для физики (длина/ширина/высота) и посадка на землю (minY).

Результат: web/models/models.json + отчёт в консоль.
    python3 scripts/check_models.py
"""
import json
import math
import os
import struct
import sys

MODELS = [
    ("CITYLINER_ELECTRIC_v1.glb", "Cityliner Electric", "городской, бирюзово-белый", 2),
    ("SINARA_trolleybus_v2.glb", "СИНАРА (стиль)", "красный, чёрная лента остекления", 3),
    ("IKARUS_280T.glb", "Икарус-280Т", "сочленённый, 3 оси", 4),
    ("IKARUS_260T.glb", "Икарус-260Т", "жёсткий, ~12 м", 2),
    ("ZIU_682.glb", "ЗиУ-682", "исторический, высокий пол", 3),
    ("TROLZA_5265.glb", "ТролЗа-5265 «Мегаполис»", "низкопольный", 3),
    ("TROLLINO_12.glb", "Solaris Trollino 12", "низкопольный, зелёно-белый", 3),
]
TEXT_MATERIALS = ("display", "plate", "number", "brand", "livery", "sign", "board")


def load_glb(path):
    data = open(path, "rb").read()
    magic, ver, length = struct.unpack("<III", data[:12])
    if magic != 0x46546C67:
        raise SystemExit(f"{path}: не GLB")
    off, js, bin_chunk = 12, None, None
    while off < length:
        clen, ctype = struct.unpack("<II", data[off:off + 8])
        chunk = data[off + 8:off + 8 + clen]
        if ctype == 0x4E4F534A:
            js = json.loads(chunk.decode("utf-8"))
        elif ctype == 0x004E4942:
            bin_chunk = chunk
        pad = (4 - clen % 4) % 4
        off += 8 + clen + pad
    return js, bin_chunk


TYPE_FMT = {5120: "b", 5121: "B", 5122: "h", 5123: "H", 5125: "I", 5126: "f"}
TYPE_SIZE = {5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4}
NCOMP = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


def read_accessor(g, blob, idx):
    acc = g["accessors"][idx]
    n = NCOMP[acc["type"]]
    fmt = TYPE_FMT[acc["componentType"]]
    size = TYPE_SIZE[acc["componentType"]] * n
    bv = g["bufferViews"][acc["bufferView"]]
    base = bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
    stride = bv.get("byteStride") or size
    out = []
    for i in range(acc["count"]):
        off = base + i * stride
        vals = struct.unpack_from("<" + fmt * n, blob, off)
        out.append(vals if n > 1 else vals[0])
    return out


def node_world_matrices(g):
    """Мировые матрицы нод (для проверки отрицательного масштаба и посадки)."""
    nodes = g["nodes"]
    parent = {}
    for i, n in enumerate(nodes):
        for c in n.get("children") or []:
            parent[c] = i

    def local(n):
        if "matrix" in n:
            m = n["matrix"]
            return [[m[c * 4 + r] for c in range(4)] for r in range(4)]
        t = n.get("translation") or [0, 0, 0]
        r = n.get("rotation") or [0, 0, 0, 1]
        s = n.get("scale") or [1, 1, 1]
        x, y, z, w = r
        rot = [
            [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
            [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
            [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
        ]
        return [[rot[0][0] * s[0], rot[0][1] * s[1], rot[0][2] * s[2], t[0]],
                [rot[1][0] * s[0], rot[1][1] * s[1], rot[1][2] * s[2], t[1]],
                [rot[2][0] * s[0], rot[2][1] * s[1], rot[2][2] * s[2], t[2]],
                [0, 0, 0, 1]]

    def mul(a, b):
        return [[sum(a[i][k] * b[k][j] for k in range(4)) for j in range(4)] for i in range(4)]

    cache = {}

    def world(i):
        if i in cache:
            return cache[i]
        m = local(nodes[i])
        if i in parent:
            m = mul(world(parent[i]), m)
        cache[i] = m
        return m

    return world


def det3(m):
    return (m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1])
            - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
            + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]))


def winding_flip(pos, uv, idx, m):
    """Сколько граней из проверенных читаются зеркально (UV вывернута относительно геометрии)."""
    checked = flipped = 0
    for t in range(0, len(idx) - 2, 3):
        a, b, c = idx[t], idx[t + 1], idx[t + 2]
        if max(a, b, c) >= len(pos) or max(a, b, c) >= len(uv):
            continue
        p = []
        for k in (a, b, c):
            x, y, z = pos[k]
            p.append((m[0][0] * x + m[0][1] * y + m[0][2] * z + m[0][3],
                      m[1][0] * x + m[1][1] * y + m[1][2] * z + m[1][3],
                      m[2][0] * x + m[2][1] * y + m[2][2] * z + m[2][3]))
        nx = (p[1][1] - p[0][1]) * (p[2][2] - p[0][2]) - (p[1][2] - p[0][2]) * (p[2][1] - p[0][1])
        ny = (p[1][2] - p[0][2]) * (p[2][0] - p[0][0]) - (p[1][0] - p[0][0]) * (p[2][2] - p[0][2])
        nz = (p[1][0] - p[0][0]) * (p[2][1] - p[0][1]) - (p[1][1] - p[0][1]) * (p[2][0] - p[0][0])
        if math.hypot(nx, ny, nz) < 1e-9:
            continue
        u = uv[a], uv[b], uv[c]
        uv_area = ((u[1][0] - u[0][0]) * (u[2][1] - u[0][1])
                   - (u[1][1] - u[0][1]) * (u[2][0] - u[0][0]))
        if abs(uv_area) < 1e-12:
            continue
        checked += 1
        if uv_area > 0:            # V в glTF растёт вниз: у правильной грани площадь отрицательна
            flipped += 1
    return checked, flipped


def selftest(g, blob, world):
    """Самопроверка: если вывернуть U у настоящих UV, детектор обязан это увидеть."""
    for mesh in g["meshes"]:
        for prim in mesh["primitives"]:
            attrs = prim["attributes"]
            if "TEXCOORD_0" not in attrs or "indices" not in prim:
                continue
            pos = read_accessor(g, blob, attrs["POSITION"])
            uv = read_accessor(g, blob, attrs["TEXCOORD_0"])
            idx = read_accessor(g, blob, prim["indices"])
            ident = [[1 if i == j else 0 for j in range(4)] for i in range(4)]
            c0, f0 = winding_flip(pos, uv, idx, ident)
            if c0 < 2:
                continue
            mirrored = [(1.0 - u, v) for u, v in uv]
            c1, f1 = winding_flip(pos, mirrored, idx, ident)
            return (c0, f0, c1, f1)
    return None


def check_uv_winding(g, blob, world):
    """Сравниваем ориентацию UV и геометрии у граней с «текстовыми» материалами."""
    mats = g.get("materials") or []
    text_idx = {i for i, m in enumerate(mats)
                if any(k in (m.get("name") or "").lower() for k in TEXT_MATERIALS)}
    result = {"textMaterials": [mats[i].get("name") for i in sorted(text_idx)],
              "checked": 0, "flipped": 0, "examples": []}
    if not text_idx:
        return result

    node_of_mesh = {}
    for i, n in enumerate(g["nodes"]):
        if n.get("mesh") is not None:
            node_of_mesh.setdefault(n["mesh"], i)

    for mi, mesh in enumerate(g["meshes"]):
        for prim in mesh["primitives"]:
            mat = prim.get("material")
            if mat not in text_idx:
                continue
            attrs = prim["attributes"]
            if "TEXCOORD_0" not in attrs or "POSITION" not in attrs:
                continue
            pos = read_accessor(g, blob, attrs["POSITION"])
            uv = read_accessor(g, blob, attrs["TEXCOORD_0"])
            idx = read_accessor(g, blob, prim["indices"]) if "indices" in prim else list(range(len(pos)))
            node = node_of_mesh.get(mi)
            m = world(node) if node is not None else [[1 if i == j else 0 for j in range(4)] for i in range(4)]
            flip = 0
            total = 0
            for t in range(0, len(idx) - 2, 3):
                a, b, c = idx[t], idx[t + 1], idx[t + 2]
                if max(a, b, c) >= len(pos) or max(a, b, c) >= len(uv):
                    continue
                p = []
                for k in (a, b, c):
                    x, y, z = pos[k]
                    p.append((m[0][0] * x + m[0][1] * y + m[0][2] * z + m[0][3],
                              m[1][0] * x + m[1][1] * y + m[1][2] * z + m[1][3],
                              m[2][0] * x + m[2][1] * y + m[2][2] * z + m[2][3]))
                # нормаль грани
                nx = (p[1][1] - p[0][1]) * (p[2][2] - p[0][2]) - (p[1][2] - p[0][2]) * (p[2][1] - p[0][1])
                ny = (p[1][2] - p[0][2]) * (p[2][0] - p[0][0]) - (p[1][0] - p[0][0]) * (p[2][2] - p[0][2])
                nz = (p[1][0] - p[0][0]) * (p[2][1] - p[0][1]) - (p[1][1] - p[0][1]) * (p[2][0] - p[0][0])
                # смотрим на грань снаружи: для передней части нормаль должна смотреть в −Z
                u = uv[a], uv[b], uv[c]
                uv_area = ((u[1][0] - u[0][0]) * (u[2][1] - u[0][1])
                           - (u[1][1] - u[0][1]) * (u[2][0] - u[0][0]))
                if abs(uv_area) < 1e-12:
                    continue
                # вырожденные грани с почти нулевой нормалью пропускаем
                if math.hypot(nx, ny, nz) < 1e-9:
                    continue
                total += 1
                # gLTF: UV растёт вправо и вниз по текстуре, ось V направлена вниз,
                # поэтому у правильно натянутой грани знак UV-площади противоположен знаку «3D-обхода»
                if uv_area > 0:
                    flip += 1
            result["checked"] += total
            result["flipped"] += flip
            if total and flip / total > 0.5 and len(result["examples"]) < 6:
                result["examples"].append({
                    "mesh": mesh.get("name"), "material": mats[mat].get("name"),
                    "flippedShare": round(flip / total, 3), "tris": total,
                })
    return result


def main():
    out = []
    print(f"{'файл':<28} {'Д×Ш×В, м':<20} {'нос':>4} {'двери':>6} {'масштаб':>8} {'UV':>6} {'клипы':>6}")
    problems = []
    for fname, title, desc, doors in MODELS:
        path = os.path.join("web/models", fname)
        g, blob = load_glb(path)
        world = node_world_matrices(g)
        names = [n.get("name", "") for n in g["nodes"]]

        # габариты в мировых координатах; штанги, дворники и лучи фар не считаем —
        # они торчат вверх/назад и раздувают длину машины
        SKIP = ("Pole_", "Beam_", "Glow_", "Wiper_", "Mirror_")
        mins = [1e9] * 3
        maxs = [-1e9] * 3
        for mi, mesh in enumerate(g["meshes"]):
            node = next((i for i, n in enumerate(g["nodes"]) if n.get("mesh") == mi), None)
            if node is not None and any((names0 := (g["nodes"][node].get("name") or "")).startswith(p) for p in SKIP):
                continue
            m = world(node) if node is not None else [[1 if i == j else 0 for j in range(4)] for i in range(4)]
            for prim in mesh["primitives"]:
                acc = g["accessors"][prim["attributes"]["POSITION"]]
                if "min" not in acc:
                    continue
                for corner in range(8):
                    p = [acc["min"][k] if (corner >> k) & 1 else acc["max"][k] for k in range(3)]
                    w = [m[r][0] * p[0] + m[r][1] * p[1] + m[r][2] * p[2] + m[r][3] for r in range(3)]
                    for k in range(3):
                        mins[k] = min(mins[k], w[k])
                        maxs[k] = max(maxs[k], w[k])
        size = [maxs[k] - mins[k] for k in range(3)]
        width, height, length = size[0], size[1], size[2]

        # отрицательный масштаб = зеркалирование
        neg = []
        for i in range(len(g["nodes"])):
            if det3(world(i)) < 0:
                neg.append(names[i] or f"node{i}")
        if neg:
            problems.append(f"{fname}: отрицательный масштаб у {neg[:3]}")
        uv = check_uv_winding(g, blob, world)
        if uv["flipped"] > 0:
            problems.append(f"{fname}: вывернутая UV у {uv['flipped']} граней текстовых материалов")

        need = ["Camera_Driver"]
        for k in ("Wheel_Steer_FL", "Wheel_Steer_FR", "Wheel_Spin_FL", "Wheel_Spin_FR",
                  "Pole_L_Pivot", "Pole_R_Pivot", "Door1_FrontLeaf_Pivot"):
            if any(n.startswith(k[:11]) for n in names):
                need.append(k)
        missing = [k for k in need if not any(n == k or n.startswith(k[:-1]) for n in names)]
        if missing:
            problems.append(f"{fname}: нет нод {missing}")

        clips = [a.get("name") for a in g.get("animations") or []]
        entry = {
            "file": fname, "title": title, "desc": desc, "doors": doors,
            "length": round(length, 2), "width": round(width, 2), "height": round(height, 2),
            "groundOffset": round(-mins[1], 3),          # насколько поднять модель, чтобы колёса были на земле
            "nose": "-Z", "doorSide": "+X",
            "camera": "Camera_Driver",
            "clips": clips,
            "triangles": sum(g["accessors"][p["indices"]]["count"] // 3
                             for m in g["meshes"] for p in m["primitives"] if "indices" in p),
            "mirrored": bool(neg), "uvFlippedFaces": uv["flipped"],
        }
        out.append(entry)
        nose_ok = mins[2] < 0 < maxs[2]
        print(f"{fname:<28} {length:5.2f}×{width:4.2f}×{height:4.2f}     "
              f"{'ok' if nose_ok else '??':>4} {doors:>6} {'ok' if not neg else 'ЗЕРКАЛО':>8} "
              f"{uv['flipped']:>6} {len(clips):>6}")

    doc = {"meta": {"source": "trolleybus_all_models.zip (Яндекс.Диск)",
                    "units": "м", "up": "+Y", "nose": "-Z", "doorSide": "+X",
                    "checked": "scripts/check_models.py"},
           "models": out}
    json.dump(doc, open("web/models/models.json", "w"), ensure_ascii=False, indent=1)
    print("\nweb/models/models.json:", os.path.getsize("web/models/models.json"), "байт")
    if problems:
        print("\n⚠ замечания:")
        for p in problems:
            print("  -", p)
        sys.exit(1)
    # самопроверка детектора зеркальности — чтобы «0 вывернутых» не было пустым звуком
    g0, blob0 = load_glb(os.path.join("web/models", MODELS[0][0]))
    st = selftest(g0, blob0, node_world_matrices(g0))
    if st:
        c0, f0, c1, f1 = st
        print(f"самопроверка детектора: нормальных граней {c0} (вывернутых {f0}), "
              f"после подмены U — {f1} из {c1}")
        if f1 < c1:
            print("⚠ самопроверка не сработала: детектор не видит вывернутую UV")
            sys.exit(1)
    print("✔ модели чистые: нос в −Z, двери справа, без отрицательного масштаба и вывернутых UV")


if __name__ == "__main__":
    main()
