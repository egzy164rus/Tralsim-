#!/bin/bash
# Квадранты под маршруты 7, 14 (ЧМК) и 17 (ЧКПЗ).
# Overpass бывает перегружен (502/504) — скрипт можно запускать повторно,
# уже собранные файлы он не перетирает.
set -e
cd "$(dirname "$0")/.."

grab () {           # $1 имя, $2 south, $3 west, $4 north, $5 east, $6 заголовок
  local name=$1
  if [ -f "web/map_${name}.json" ] && [ "${FORCE:-0}" != "1" ]; then
    echo "✔ web/map_${name}.json уже есть — пропускаю"
    return
  fi
  cp web/map.json /tmp/map_main_backup.json
  echo "→ OSM: ${name} (${2},${3} … ${4},${5})"
  python3 scripts/fetch_area.py "$name" "$2" "$3" "$4" "$5"
  echo "→ сборка слоёв: ${name}"
  python3 scripts/build_map.py "$name" --title "$6"
  mv web/map.json "web/map_${name}.json"
  cp /tmp/map_main_backup.json web/map.json
  gzip -f "data/${name}_raw.json"
  ls -la "web/map_${name}.json"
}

# Северо-восток: Калининский район, ЧКПЗ, маршрут 17 (Молдавская → ЧКПЗ)
grab ne 55.1950 61.4050 55.2620 61.5300 "СВ · ЧКПЗ · маршрут 17"
# Юго-восток: Ленинский/Тракторозаводский, ЧМК, маршруты 7 и 14
grab se 55.1200 61.4050 55.1950 61.5300 "ЮВ · ЧМК · маршруты 7 и 14"

echo DONE_QUADRANTS
