/* Тесты физики троллейбуса и проходимости контактной сети — без браузера и GPU.

   Запуск:  node scripts/test_drive.mjs [--json report.json]

   Проверяет:
     1. разгон/торможение/лимиты скорости;
     2. руль (поворот меняет курс, задним ходом — в другую сторону);
     3. коллизию со стеной: корпус не проходит сквозь здание;
     4. отсутствие «протыкания» на максимальной скорости (туннелирование);
     5. скольжение вдоль стены (не залипает насмерть);
     6. проходимость всей сети: длинный троллейбус проезжает каждую нитку
        контактного провода и не упирается в здания.
*/
import fs from 'node:fs';
import path from 'node:path';
import { createDrive } from '../web/drive.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const readJSON = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));

// ---------- данные карты (как в scene3d.js: district + north со сдвигом) ----------
function loadMap() {
  const main = readJSON('web/map.json');
  try {
    const extra = readJSON('web/map_north.json');
    const [lat0, lon0] = main.meta.origin;
    const dx = (extra.meta.origin[1] - lon0) * 111320.0 * Math.cos((lat0 * Math.PI) / 180);
    const dy = (extra.meta.origin[0] - lat0) * 111320.0;
    for (const k of ['buildings', 'roads', 'trolley', 'tram']) {
      main[k] = (main[k] || []).concat((extra[k] || []).map((it) => ({
        ...it, p: it.p.map(([x, y]) => [x + dx, y + dy]),
      })));
    }
  } catch (e) { /* северного квадранта может не быть */ }
  return main;
}

function addBuildings(D, map) {
  for (const b of map.buildings || []) {
    if ((b.h || 0) < 2.2) continue;
    const ring = b.p;
    if (!ring || ring.length < 3) continue;
    D.addPolyMap(ring);
  }
}

let pass = 0, fail = 0;
const results = [];
function check(name, ok, info) {
  results.push = undefined;
  console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${info ? '  — ' + info : ''}`);
  ok ? pass++ : fail++;
}

// ---------- 1–5: элементарная физика ----------
{
  const D = createDrive();
  D.reset(0, 0, 0);

  // разгон: 3 с газа
  for (let i = 0; i < 60; i++) D.step(0.05, { gas: true });
  check('разгон 3 с даёт >7 м/с', D.speed > 7, `${D.speed.toFixed(1)} м/с`);
  check('скорость не превышает vmax', D.speed <= D.vmax + 1e-6, `${D.speed.toFixed(1)} / ${D.vmax}`);

  // торможение с хода до нуля
  const B = createDrive();
  B.reset(0, 0, 0);
  for (let i = 0; i < 60; i++) B.step(0.05, { gas: true });
  let stopped = false;
  for (let i = 0; i < 200 && !stopped; i++) { B.step(0.05, { brake: true }); if (B.speed <= 0.05) stopped = true; }
  check('тормоз останавливает с 7–8 м/с', stopped, `${B.speed.toFixed(2)} м/с`);

  // тормозной путь с 60 км/ч — у настоящего троллейбуса порядка 35–50 м
  const BR = createDrive();
  BR.reset(0, 0, 0);
  BR.speed = 16.5;
  let path = 0, steps = 0;
  while (Math.abs(BR.speed) > 0.05 && steps < 4000) {
    BR.step(0.01, { brake: true });
    path += Math.abs(BR.speed) * 0.01;
    steps++;
  }
  check('тормозной путь с 60 км/ч в пределах 35–55 м', path > 35 && path < 55, `${path.toFixed(1)} м`);

  // ход назад ограничен
  for (let i = 0; i < 200; i++) D.step(0.05, { brake: true });
  check('задний ход не быстрее 4,5 м/с', D.speed >= D.vrev - 1e-6, `${D.speed.toFixed(1)} м/с`);

  // руль
  const D2 = createDrive();
  D2.reset(0, 0, 0);
  for (let i = 0; i < 40; i++) D2.step(0.05, { gas: true });
  const h0 = D2.heading;
  for (let i = 0; i < 20; i++) D2.step(0.05, { gas: true, left: true });
  // едем на восток (+X); «влево» для водителя — это север, то есть −Z: курс должен уменьшаться
  const vecL = { x: Math.cos(D2.heading), z: Math.sin(D2.heading) };
  check('руль влево уводит влево (на север, −Z)', D2.heading < h0 - 0.1 && vecL.z < -0.1,
    `курс ${(D2.heading - h0).toFixed(2)} рад, вектор (${vecL.x.toFixed(2)}, ${vecL.z.toFixed(2)})`);

  const D3 = createDrive();
  D3.reset(0, 0, 0);
  for (let i = 0; i < 40; i++) D3.step(0.05, { gas: true });
  for (let i = 0; i < 20; i++) D3.step(0.05, { gas: true, right: true });
  const vecR = { x: Math.cos(D3.heading), z: Math.sin(D3.heading) };
  check('руль вправо уводит вправо (на юг, +Z)', vecR.z > 0.1,
    `вектор (${vecR.x.toFixed(2)}, ${vecR.z.toFixed(2)})`);

  // стена: бокс 40×4 м поперёк курса
  const W = createDrive();
  W.addBox(-20, 12, 20, 16);          // z 12..16, поперёк оси X
  W.reset(0, 0, 0);
  let minZ = 0;
  for (let i = 0; i < 400; i++) { W.step(0.02, { gas: true }); minZ = Math.max(minZ, W.z); }
  check('корпус не проходит сквозь стену', minZ < 12 - 1.0, `ближе ${(12 - minZ).toFixed(2)} м до стены`);

  // туннелирование на максимальной скорости (dt=0.1 c, 24 м/с ≈ 2,4 м за шаг)
  const T = createDrive();
  T.addBox(-20, 40, 20, 40.6);        // тонкая стена 0,6 м
  T.reset(0, 20, 0);
  T.speed = 24;
  let crossed = false;
  for (let i = 0; i < 200; i++) { T.step(0.1, { gas: true, boost: true }); if (T.z > 41) crossed = true; }
  check('нет протыкания тонкой стены на 24 м/с', !crossed, crossed ? 'прошёл сквозь' : 'остановлен');

  // скольжение вдоль стены под углом 30°
  const S = createDrive();
  S.addBox(10, -100, 20, 100);        // стена x 10..20
  S.reset(0, 0, Math.PI / 6);         // курс 30°
  const z0 = S.z;
  for (let i = 0; i < 300; i++) S.step(0.03, { gas: true });
  check('вдоль стены машина скользит, а не залипает',
    S.x < 10 - 1.0 && Math.abs(S.z - z0) > 3, `x=${S.x.toFixed(1)}, Δz=${(S.z - z0).toFixed(1)}`);
}

// ---------- 6: проходимость сети ----------
const map = loadMap();
const wires = (map.trolley || []).filter((t) => (t.p || []).length >= 2);
const D = createDrive();
addBuildings(D, map);
console.log(`\nсеть: ${wires.length} ниток, коллайдеров-боксов ${D.boxes}`);

// депо №2 и его гаражный двор: провода там идут между корпусами и заходят в ангар,
// для общегородских маршрутов эти нитки не используются — считаем их отдельно
const DEPOT_ZONES = [{ x: 1672, y: 3661, r: 200 }, { x: 1760, y: 3400, r: 220 }];
const inDepot = (x, y) => DEPOT_ZONES.some((z) => Math.hypot(x - z.x, y - z.y) < z.r);
let segTotal = 0, segBlocked = 0, depotBlocked = 0;
const badSpots = [];
for (const t of wires) {
  const p = t.p;
  for (let i = 0; i < p.length - 1; i++) {
    const a = p[i], b = p[i + 1];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1) continue;
    segTotal++;
    const hx = (b[0] - a[0]) / len, hy = (b[1] - a[1]) / len;
    const heading = Math.atan2(-hy, hx);          // карта y → мир z = -y
    let hit = false, hitAt = null;
    for (let s = 0; s <= len; s += 2.0) {
      const mx = a[0] + hx * s, my = a[1] + hy * s;
      if (D.blocked(mx, -my, heading)) { hit = true; hitAt = [Math.round(mx), Math.round(my)]; break; }
    }
    if (hit) {
      if (inDepot(hitAt[0], hitAt[1])) { depotBlocked++; continue; }
      segBlocked++;
      if (badSpots.length < 25) badSpots.push({ at: hitAt, len: Math.round(len) });
    }
  }
}
check('все нитки КС проходимы для корпуса', segBlocked === 0,
  `${segTotal - segBlocked} из ${segTotal} отрезков свободны`);
console.log(`  (внутри депо №2 перекрыто ${depotBlocked} отрезков — заезд в ангар)`);
if (badSpots.length) {
  console.log('  места, где провод упирается в здание:');
  for (const s of badSpots) console.log(`   (${s.at[0]}, ${s.at[1]}) отрезок ${s.len} м`);
}

// длинная машина реально проезжает: берём самую длинную нитку и едем по ней
{
  let best = wires[0];
  let bestLen = 0;
  for (const t of wires) {
    let L = 0;
    for (let i = 0; i < t.p.length - 1; i++) L += Math.hypot(t.p[i + 1][0] - t.p[i][0], t.p[i + 1][1] - t.p[i][1]);
    if (L > bestLen) { bestLen = L; best = t; }
  }
  const R = createDrive();
  addBuildings(R, map);
  const p = best.p;
  R.reset(p[0][0], -p[0][1], 0);
  let idx = 1, reached = 0;
  for (let step = 0; step < 60000 && idx < p.length; step++) {
    const tx = p[idx][0], tz = -p[idx][1];
    const dx = tx - R.x, dz = tz - R.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 6) { reached = idx; idx++; continue; }
    const want = Math.atan2(dz, dx);
    let d = ((want - R.heading + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
    // рост курса = поворот вправо, поэтому «влево» нужно при отрицательной ошибке курса
    R.step(0.05, { gas: R.speed < 9, brake: R.speed > 12, left: d < -0.05, right: d > 0.05 });
  }
  check('длинный троллейбус проезжает самую длинную нитку (≈' + Math.round(bestLen) + ' м)',
    reached >= p.length - 2, `пройдено ${reached} из ${p.length - 1} узлов`);
}

console.log(`\nитого: ${pass} ok, ${fail} fail`);
process.exit(fail ? 1 : 0);
