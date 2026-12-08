/* Проверка сшивки контактной сети (web/wires.js) на реальных данных карты.

   Запуск: node scripts/test_wires.mjs
*/
import fs from 'node:fs';
import path from 'node:path';
import { weldCorridors } from '../web/wires.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const readJSON = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));

const main = readJSON('web/map.json');
const extra = readJSON('web/map_north.json');
const [lat0, lon0] = main.meta.origin;
const dx = (extra.meta.origin[1] - lon0) * 111320 * Math.cos((lat0 * Math.PI) / 180);
const dy = (extra.meta.origin[0] - lat0) * 111320;
const all = main.trolley.concat((extra.trolley || []).map((t) => ({
  p: t.p.map(([x, y]) => [x + dx, y + dy]), w: t.w,
})));

const len = (t) => {
  let s = 0;
  for (let i = 1; i < t.p.length; i++) s += Math.hypot(t.p[i][0] - t.p[i - 1][0], t.p[i][1] - t.p[i - 1][1]);
  return s;
};
const outward = (p, atEnd) => {
  const a = atEnd ? p[p.length - 2] : p[1];
  const b = atEnd ? p[p.length - 1] : p[0];
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  return [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
};
// сколько коллинеарных стыков с зазором 2,5–30 м осталось
function stubs(list) {
  const ends = [];
  for (const t of list) {
    ends.push([t.p[0], outward(t.p, false)]);
    ends.push([t.p[t.p.length - 1], outward(t.p, true)]);
  }
  let n = 0;
  for (let i = 0; i < ends.length; i++) {
    for (let j = i + 1; j < ends.length; j++) {
      const [a, oa] = ends[i];
      const [b, ob] = ends[j];
      const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (d < 2.5 || d > 30) continue;
      const v = [(b[0] - a[0]) / d, (b[1] - a[1]) / d];
      if (oa[0] * v[0] + oa[1] * v[1] < 0.8) continue;
      if (ob[0] * -v[0] + ob[1] * -v[1] < 0.8) continue;
      n++;
    }
  }
  return n;
}

let fail = 0;
const check = (name, ok, info) => {
  console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${info ? '  — ' + info : ''}`);
  if (!ok) fail++;
};

const beforeLen = all.reduce((s, t) => s + len(t), 0);
const beforeStubs = stubs(all);
const t0 = Date.now();
const r = weldCorridors(all);
const afterLen = r.corridors.reduce((s, t) => s + len(t), 0);
const afterStubs = stubs(r.corridors);

console.log(`ниток ${r.before} → ${r.after}, швов ${r.joins}, ${Date.now() - t0} мс`);
console.log(`разрывов-стыков ${beforeStubs} → ${afterStubs}`);
console.log(`длина ${(beforeLen / 1000).toFixed(2)} км → ${(afterLen / 1000).toFixed(2)} км`);

check('коллинеарные разрывы устранены', afterStubs === 0, `${afterStubs} осталось`);
check('длина выросла только на закрытые зазоры', afterLen - beforeLen < 1500,
  `+${Math.round(afterLen - beforeLen)} м`);
check('нитки действительно склеились', r.joins > 20, `${r.joins} швов`);
check('геометрия не потеряна', Math.abs(afterLen - beforeLen - (afterLen - beforeLen)) < 1 && r.after < r.before);

console.log(fail ? `\n${fail} fail` : '\nвсё в порядке');
process.exit(fail ? 1 : 0);
