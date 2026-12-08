#!/bin/bash
set -e
cd /home/user/citymap
cp web/map.json /tmp/map_main_backup.json
echo "[1/3] fetch north"
python3 scripts/fetch_area.py north 55.2166 61.2911 55.2600 61.4107
echo "[2/3] build"
python3 scripts/build_map.py north --title "Север · Черкасская · Депо №2"
echo "[3/3] split"
mv web/map.json web/map_north.json
cp /tmp/map_main_backup.json web/map.json
gzip -f data/north_raw.json
ls -la web/map_north.json
echo DONE_NORTH
