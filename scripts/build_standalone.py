"""Собирает автономный HTML (один файл): карта работает без сервера, просто двойным щелчком.

Использование: python3 scripts/build_standalone.py out/citymap_2d.html
Данные вшиваются внутрь, используется 2D-движок на Canvas 2D (без ES-модулей и fetch).
"""
import json, re, sys, os

out_path = sys.argv[1] if len(sys.argv) > 1 else "out/citymap_2d.html"

html = open("web/index.html", encoding="utf-8").read()
css = re.search(r"<style>(.*?)</style>", html, re.S).group(1)
body = re.search(r"<body>(.*?)<script", html, re.S).group(1)
scene = open("web/scene2d.js", encoding="utf-8").read()
data = open("web/map.json", encoding="utf-8").read()

# 2D-движок: данные берём из вшитого блока, кнопку выбора движка убираем
scene = scene.replace(
    "map = await getJSON('./map.json');",
    "map = JSON.parse(document.getElementById('map-data').textContent);")
scene = scene.replace("$('engine').onclick = () => { location.search = '?engine=3d'; };", "")
scene = scene.replace("$('engine').textContent = 'Движок: 2D';",
                      "$('engine').textContent = 'Автономный файл · 2D';")

if "</script" in data.lower():
    data = data.replace("</", "<\\/")

meta = json.loads(data)["meta"]
title = meta.get("title") or meta.get("name")

page = f"""<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title} — карта района (автономный файл)</title>
<style>{css}
  #loading{{ display:none; }}
</style>
</head>
<body>
{body}
<script id="map-data" type="application/json">{data}</script>
<script>
(function(){{
{scene}
}})();
</script>
</body>
</html>
"""
os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)
open(out_path, "w", encoding="utf-8").write(page)
print(f"{out_path}: {os.path.getsize(out_path)/1048576:.1f} МБ")
