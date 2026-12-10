/* Тесты выбора точки старта рейса — на реальных данных карты, без браузера и GPU.

   Запуск:  node scripts/test_start.mjs [--json report.json]

   Проверяет по всем 20 маршрутам:
     1. троллейбус ставится на настоящий асфальт (а не в траву и не на дорожку);
     2. корпус помещается на проезжей части (по 1,5 м асфальта сбоку);
     3. машина стоит вдоль дороги, а не поперёк перекрёстка;
     4. старт сдвигается, если место занято коллайдером (столб, павильон, дерево);
     5. если дорог под ниткой нет вообще — честно возвращается null.
*/
import fs from 'node:fs';
import path from 'node:path';
import { pickStart, planStart, freeStartSpot, pathDir, BUS_HALF, MIN_ROAD_W } from '../web/start.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const readJSON = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));

let ok = 0;
const fails = [];
function check(name, cond, extra = '') {
  if (cond) { ok++; console.log('  ✔', name, extra); }
  else { fails.push(name); console.log('  ✘', name, extra); }
}

/* ---------------- карта: основной район + северный квадрант + все районы ------- */
const main = readJSON('web/map.json');
const lat0 = main.meta.origin[0], lon0 = main.meta.origin[1];
function attach(extra) {
  const dx = (extra.meta.origin[1] - lon0) * 111320 * Math.cos(lat0 * Math.PI / 180);
  const dy = (extra.meta.origin[0] - lat0) * 111320;
  const mv = (p) => [p[0] + dx, p[1] + dy];
  for (const k of ['buildings', 'roads', 'water', 'waterlines', 'green', 'landuse', 'rail', 'tram', 'trolley', 'special']) {
    const src = extra[k];
    if (!Array.isArray(src)) continue;
    if (!Array.isArray(main[k])) main[k] = [];
    for (const it of src) {
      if (it.p) it.p = it.p.map(mv);
      if (it.holes) it.holes = it.holes.map((h) => h.map(mv));
      main[k].push(it);
    }
  }
}
try { attach(readJSON('web/map_north.json')); } catch (e) { /* квадранта может не быть */ }
for (const q of readJSON('web/quadrants.json')) {
  try { attach(readJSON('web/' + q.file)); } catch (e) { /* район не выкачан — пропускаем */ }
}

const RG = 200;
const grid = new Map();
for (const rd of main.roads) {
  const w = rd.w || 6, pts = rd.p;
  if (rd.t) continue;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1];
    const key = Math.floor((a[0] + b[0]) / 2 / RG) + '|' + Math.floor((a[1] + b[1]) / 2 / RG);
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push([a[0], a[1], b[0], b[1], w]);
  }
}
/** Как scene3d.nearestRoadInfo: ближайший отрезок дороги в окрестности. */
function nearestRoad(x, y) {
  let best = null;
  for (let gx = -1; gx <= 1; gx++) for (let gy = -1; gy <= 1; gy++) {
    const list = grid.get((Math.floor(x / RG) + gx) + '|' + (Math.floor(y / RG) + gy));
    if (!list) continue;
    for (const [x1, y1, x2, y2, w] of list) {
      const dx = x2 - x1, dy = y2 - y1, L2 = dx * dx + dy * dy || 1;
      let t = ((x - x1) * dx + (y - y1) * dy) / L2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const px = x1 + dx * t, py = y1 + dy * t;
      const d = Math.hypot(x - px, y - py);
      if (!best || d < best.d) {
        const L = Math.sqrt(L2) || 1;
        best = { d, w, px, py, ux: dx / L, uy: dy / L };
      }
    }
  }
  return best;
}

console.log(`дорог на карте: ${main.roads.length}`);

/* ---------------- 1…3: каждый маршрут ---------------- */
const routes = readJSON('web/routes.json').routes;
let onAsphalt = 0, aligned = 0, fits = 0, noStart = [];
const rows = [];
for (const r of routes) {
  const st = pickStart(r.path, nearestRoad);
  if (!st) { noStart.push(`${r.ref} ${r.from}`); rows.push([r.ref, 'нет данных', '', '']); continue; }
  const rd = nearestRoad(st.x, st.y);
  const clearance = rd ? rd.w / 2 - rd.d : -1;
  const isOn = rd && rd.d <= rd.w / 2 - BUS_HALF + 0.2;
  const isAligned = st.agree >= 0.86 || st.fallback;
  const isFits = clearance >= BUS_HALF - 0.2;
  if (isOn) onAsphalt++;
  if (isAligned) aligned++;
  if (isFits) fits++;
  rows.push([r.ref, st.index, rd ? `${rd.w.toFixed(1)} м` : '—', `${st.agree.toFixed(2)}`]);
  if (!isOn || !isAligned) {
    console.log(`  ⚠ ${r.ref} ${r.from}: дорога ${rd ? rd.w.toFixed(1) : '—'} м, ` +
      `отступ ${rd ? rd.d.toFixed(1) : '—'} м, согласование ${st.agree.toFixed(2)}`);
  }
}
check('все 20 маршрутов получают точку старта', noStart.length === 0, noStart.join('; '));
check('старт на асфальте (корпус целиком на проезжей части)', onAsphalt === routes.length,
  `${onAsphalt}/${routes.length}`);
check('корпус помещается по ширине', fits === routes.length, `${fits}/${routes.length}`);
check('машина стоит вдоль дороги', aligned === routes.length, `${aligned}/${routes.length}`);

/* ---------------- 4: сдвиг со занятого места ---------------- */
const anyRoute = routes[0];
const st0 = pickStart(anyRoute.path, nearestRoad);
const blockedOnly = (x, z) => Math.abs(x - st0.x) < 1 && Math.abs(z + st0.y) < 1;   // «всё занято» только в старте
const spot = freeStartSpot(st0, blockedOnly);
check('занятую точку старта сдвигает', !!spot && Math.hypot(spot.x - st0.x, spot.y - st0.y) > 1,
  spot ? `${Math.hypot(spot.x - st0.x, spot.y - st0.y).toFixed(1)} м в сторону` : 'сдвига нет');

const plan = planStart(anyRoute.path, nearestRoad, blockedOnly);
check('planStart отдаёт свободную точку', !!plan && plan.free, plan ? `точка ${plan.index}` : 'null');
check('внутри занятой зоны действительно занято',
  blockedOnly(plan.x, -plan.y) === false);

const nowhere = planStart([[0, 0], [10, 10]], () => null, null);
check('без дорог — честный null', nowhere === null);

/* ---------------- 5: геометрия направления ---------------- */
const dir = pathDir([[0, 0], [10, 0], [20, 0]], 1);
check('направление нитки единичное', Math.abs(Math.hypot(dir[0], dir[1]) - 1) < 1e-9 &&
  Math.abs(dir[0] - 1) < 1e-9, `(${dir[0].toFixed(2)}, ${dir[1].toFixed(2)})`);

const flat = pickStart([[0, 0], [100, 0]], (x, y) => ({ d: 0, w: 14, px: x, py: y, ux: 1, uy: 0 }));
check('правая полоса: смещение по нормали к ходу', Math.abs(flat.x - 0) < 1e-9 && Math.abs(flat.y + 2.0) < 1e-9,
  `(${flat.x.toFixed(1)}, ${flat.y.toFixed(1)})`);
check('курс вдоль дороги на восток', Math.abs(flat.heading) < 1e-9, flat.heading.toFixed(3));
check('порог ширины дороги соблюдён', MIN_ROAD_W === 7);

console.log('\nмаршрут | точка | дорога | согласование');
for (const row of rows) console.log('  ' + row.join(' | '));

const out = path.join('/tmp', 'test_start_report.json');
fs.writeFileSync(out, JSON.stringify({ ok, fail: fails.length, fails }, null, 2));
console.log(`\n${fails.length ? '✘' : '✔'} старт рейса: ${ok} ok, ${fails.length} fail`);
if (fails.length) { console.log('  провалы:', fails.join('; ')); process.exit(1); }
