"""Проверочный 2D-план по собранным данным: out/<имя>_plan.png"""
import json, sys
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.patches import Polygon as PP
from matplotlib.collections import LineCollection

name = sys.argv[1] if len(sys.argv) > 1 else "test"
d = json.load(open("web/map.json"))
m = d["meta"]
x0, y0 = m["center"]
w, h = m["extent"]

fig, ax = plt.subplots(figsize=(16, 16 * h / w), dpi=100)
ax.set_facecolor("#e8e4dc")

COL = {"residential": "#dcd2c4", "industrial": "#cfc6c6", "commercial": "#e0d6c8",
       "railway": "#cfc6c6", "construction": "#d6cfc6", "quarry": "#c9c2ba",
       "farmland": "#dfe0c8", "public": "#e2ddd2", "grass": "#cfe0bd"}
for lu in d["landuse"]:
    ax.add_patch(PP(lu["p"], closed=True, facecolor=COL.get(lu["k"], "#ddd8cf"),
                    edgecolor="none", zorder=1))
GRE = {"forest": "#a9c99a", "park": "#b7d6a4", "grass": "#c6dda8", "scrub": "#bcd2a0",
       "pitch": "#a8d0a0", "playground": "#c9d8b0", "cemetery": "#c3cdb4",
       "allotments": "#cbd8b3", "sand": "#e5dfc0"}
for g in d["green"]:
    ax.add_patch(PP(g["p"], closed=True, facecolor=GRE.get(g["k"], "#c2d8a8"),
                    edgecolor="none", zorder=2))
for wt in d["water"]:
    ax.add_patch(PP(wt["p"], closed=True, facecolor="#9fc6e0", edgecolor="#7aa9c9",
                    lw=.6, zorder=5))
cls_w = {"motorway": 3.2, "trunk": 3.0, "primary": 2.6, "secondary": 2.0, "tertiary": 1.6,
         "residential": 1.1, "service": .6, "footway": .35}
for r in d["roads"]:
    ax.plot([p[0] for p in r["p"]], [p[1] for p in r["p"]],
            color="#fffdf7" if r["c"] != "footway" else "#e7e0d2",
            lw=cls_w.get(r["c"], .8) * 1.6, solid_capstyle="round", zorder=6)
for r in d["roads"]:
    ax.plot([p[0] for p in r["p"]], [p[1] for p in r["p"]],
            color="#e8c76a" if r["c"] in ("primary", "trunk", "motorway") else "#d9cdb6",
            lw=cls_w.get(r["c"], .8), solid_capstyle="round", zorder=7)
for rl in d["rail"]:
    ax.plot([p[0] for p in rl["p"]], [p[1] for p in rl["p"]], color="#6b6b6b",
            lw=.8, ls=(0, (4, 2)), zorder=7)
for wl in d["waterlines"]:
    ax.plot([p[0] for p in wl["p"]], [p[1] for p in wl["p"]], color="#8fbdd8",
            lw=max(.6, min(4, wl["w"] / 8)), zorder=6)
BK = {"residential": "#c9b79d", "house": "#d8c3a5", "industrial": "#b3a9a9",
      "commercial": "#c8b49a", "public": "#c2ae95", "utility": "#c0b6ac", "other": "#cbb9a2"}
for b in d["buildings"]:
    ax.add_patch(PP(b["p"], closed=True, facecolor=BK.get(b["k"], "#ccc"),
                    edgecolor="#8a7a68", lw=.25, zorder=8))
ax.add_collection(LineCollection([], linewidths=0))
ax.set_xlim(x0 - w / 2, x0 + w / 2); ax.set_ylim(y0 - h / 2, y0 + h / 2)
ax.set_aspect("equal"); ax.set_xticks([]); ax.set_yticks([])
for sp in ax.spines.values():
    sp.set_visible(False)
ax.set_title(f'{m["name"]}  ·  {w:.0f}×{h:.0f} м  ·  домов {m["counts"]["buildings"]}  ·  OSM',
             fontsize=11)
fig.savefig(f"out/{name}_plan.png", bbox_inches="tight", facecolor="white")
print("out/%s_plan.png" % name)
