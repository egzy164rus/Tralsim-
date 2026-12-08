import json, math
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.patches import Polygon as PP

d = json.load(open("data/water.json"))
fig, ax = plt.subplots(figsize=(16, 14), dpi=110)
for el in d["elements"]:
    name = el.get("tags", {}).get("name", "")
    if el["type"] == "way":
        pts = [(p["lon"], p["lat"]) for p in el["geometry"]]
        if len(pts) < 3: continue
        ax.add_patch(PP(pts, closed=True, facecolor="#7fb8e6", edgecolor="#2b5f8a", lw=0.5))
        cx = sum(p[0] for p in pts)/len(pts); cy = sum(p[1] for p in pts)/len(pts)
        a = abs(sum(pts[i][0]*pts[(i+1)%len(pts)][1]-pts[(i+1)%len(pts)][0]*pts[i][1] for i in range(len(pts)))/2)
        if name and a > 5e-5:
            ax.text(cx, cy, f"{name}\n{a*1e4:.0f}k", fontsize=6, ha="center", color="#00204a")
    else:
        for m in el.get("members", []):
            if m.get("role") == "outer" and "geometry" in m:
                pts = [(p["lon"], p["lat"]) for p in m["geometry"]]
                if len(pts) < 3: continue
                ax.add_patch(PP(pts, closed=True, facecolor="#7fb8e6", edgecolor="#2b5f8a", lw=0.5))
        if name:
            ax.text(el["bounds"]["minlon"], el["bounds"]["minlat"], name, fontsize=7, color="#00204a")
ax.set_xlim(61.20, 61.55); ax.set_ylim(55.08, 55.28)
ax.set_aspect(1/math.cos(math.radians(55.17)))
ax.grid(alpha=.2); ax.set_title("Chelyabinsk water (OSM)")
fig.savefig("out/water_map.png", bbox_inches="tight")
print("ok")
