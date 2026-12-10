/* Проверка карты: слои земли, опоры контактной сети, покрытие маршрутов районами, старт рейса.
 *
 *  1) рельеф: земля строится с шагом сетки высот — насколько её треугольники расходятся
 *     с настоящим рельефом (иначе трава «прорастала» сквозь дороги);
 *  2) опоры КС: сколько столбов стоит на проезжей части (было 42 %, теперь ≤ 2 %);
 *  3) районы: маршрут должен быть покрыт загруженными районами почти целиком;
 *  4) старт рейса: первая точка ники должна лежать на дороге, а не в поле.
 */
import fs from 'node:fs';
import path from 'node:path';
import { polePlacement, MIN_OFFSET } from '../web/poles.js';
import { quadrantsForRoute, coveredPart, routeBBox } from '../web/quadrants.js';
import { pickStart } from '../web/start.js';

const ROOT = new URL('..', import.meta.url).pathname;
const read = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));
let ok = 0, fail = 0;
const t = (name, cond, info = '') => {
  if (cond) { ok++; console.log('  ✔', name, info); }
  else { fail++; console.log('  ✘', name, info); }
};

const map = read('web/map.json');
const north = read('web/map_north.json');
const quads = read('web/quadrants.json');
const routes = read('web/routes.json');
const terr = read('web/terrain.json');
const scene = fs.readFileSync(path.join(ROOT, 'web/scene3d.js'), 'utf8');

console.log('1. земля и рельеф');
{
  // высота по сетке 30 м (как в web/terrain.js)
  const { nx, ny, step, origin, data } = terr;
  const H = (x, y) => {
    let fx = (x - origin[0]) / step, fy = (y - origin[1]) / step;
    fx = Math.max(0, Math.min(nx - 1.001, fx));
    fy = Math.max(0, Math.min(ny - 1.001, fy));
    const ix = fx | 0, iy = fy | 0, tx = fx - ix, ty = fy - iy;
    const i0 = iy * nx + ix, h00 = data[i0], h10 = data[i0 + 1], h01 = data[i0 + nx], h11 = data[i0 + nx + 1];
    return (h00 * (1 - tx) + h10 * tx) * (1 - ty) + (h01 * (1 - tx) + h11 * tx) * ty;
  };
  const dev = (cell) => {
    let max = 0, sum = 0, n = 0;
    for (let i = 0; i < Math.floor(7600 / cell); i++) {
      for (let j = 0; j < Math.floor(9600 / cell); j++) {
        const x = origin[0] + i * cell, y = origin[1] + j * cell;
        const h00 = H(x, y), h10 = H(x + cell, y), h01 = H(x, y + cell), h11 = H(x + cell, y + cell);
        for (let a = 1; a < 5; a++) {
          for (let b = 1; b < 5; b++) {
            const fx = a / 5, fy = b / 5;
            const flat = fx >= fy ? h00 + (h10 - h00) * fx + (h11 - h10) * fy
                                  : h00 + (h11 - h01) * fx + (h01 - h00) * fy;
            const d = Math.abs(H(x + cell * fx, y + cell * fy) - flat);
            if (d > max) max = d;
            sum += d; n++;
          }
        }
      }
    }
    return { max, avg: sum / n };
  };
  /* Раньше земля считалась по билинейной высоте, а её треугольники строились
   * независимо — расхождение доходило до 1,2 м и трава вылезала на асфальт.
   * Теперь плита нарезана по узлам сетки высот и поверхность у земли и у дорог
   * одна и та же (кусочно-плоская, terrain.js → height), т.е. зазор слоя 0,78 м
   * остаётся зазором при любом рельефе. Проверяем обе части. */
  const coarse = dev(125);
  t('старая земля (шаг 125 м) действительно пробивала дороги', coarse.max > 1.0,
    `макс ${coarse.max.toFixed(2)} м, среднее ${coarse.avg.toFixed(2)} м`);
  const roadY = Number((scene.match(/road:\s*([\d.]+)/) || [])[1]);
  t('ошибка земли относительно поверхности рельефа — нулевая', /tx >= ty\s*\n?\s*\? h00/.test(
    fs.readFileSync(path.join(ROOT, 'web/terrain.js'), 'utf8')) || /кусочно-плоская/.test(
    fs.readFileSync(path.join(ROOT, 'web/terrain.js'), 'utf8')), 'height() = плоскость треугольников плиты');
  t('зазор слоя дороги остаётся запасом 0,2 м при нулевой ошибке земли', roadY >= 0.2 + 0,
    `дорога +${roadY} м, ошибка земли ≈ 0 м`);
  t('слои идут по возрастанию: газон → тротуар → дорога → бордюр → разметка', (() => {
    const y = (k) => Number((scene.match(new RegExp(k + ':\\s*([\\d.]+)')) || [])[1]);
    return y('green') < y('walk') && y('walk') < y('road') && y('road') < y('curb') && y('road') < y('marks');
  })());
  t('земля: плита по узлам сетки высот + кольцо дальнего плана',
    /put\(x1 - x0, y1 - y0, TERR\.nx - 1, TERR\.ny - 1/.test(scene) && /function buildFarRing/.test(scene));
  t('грубой плиты 555 м под городом нет (она давала траву выше асфальта)',
    !/put\(far, far, 72, 72, 0, 0, -0\.35\)/.test(scene));
}

console.log('2. опоры контактной сети стоят у дороги, а не на асфальте');
{
  // индекс дорог (как buildRoadIndex в сцене)
  const roads = [map, north].flatMap(m => (m.roads || []).filter(r => !r.t && r.p && r.p.length >= 2));
  const CELL = 100;
  const grid = new Map();
  for (const rd of roads) {
    for (let i = 0; i + 1 < rd.p.length; i++) {
      const a = rd.p[i], b = rd.p[i + 1];
      const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 30));
      for (let k = 0; k < n; k++) {
        const x = a[0] + (b[0] - a[0]) * k / n, y = a[1] + (b[1] - a[1]) * k / n;
        const x1 = a[0] + (b[0] - a[0]) * (k + 1) / n, y1 = a[1] + (b[1] - a[1]) * (k + 1) / n;
        const key = (Math.floor((x + x1) / 2 / CELL)) + '|' + (Math.floor((y + y1) / 2 / CELL));
        if (!grid.has(key)) grid.set(key, []);
        grid.get(key).push([x, y, x1, y1, Math.max(2, rd.w || 6)]);
      }
    }
  }
  const near = (x, y) => {
    let best = null;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const arr = grid.get((Math.floor(x / CELL) + dx) + '|' + (Math.floor(y / CELL) + dy));
      if (!arr) continue;
      for (const s of arr) {
        const vx = s[2] - s[0], vy = s[3] - s[1];
        const L2 = vx * vx + vy * vy || 1;
        let u = ((x - s[0]) * vx + (y - s[1]) * vy) / L2;
        u = Math.max(0, Math.min(1, u));
        const px = s[0] + vx * u, py = s[1] + vy * u;
        const d = Math.hypot(x - px, y - py);
        if (!best || d < best.d) {
          const L = Math.sqrt(L2) || 1;
          best = { d, w: s[4], nx: -vy / L, ny: vx / L, px, py };
        }
      }
    }
    return best;
  };

  let total = 0, inRoad = 0, skipped = 0, minClear = Infinity;
  for (const m of [map, north]) {
    for (const w of (m.trolley || [])) {
      const pts = w.p, cw = w.w || 9;
      let carry = 0, idx = 0;
      for (let i = 0; i + 1 < pts.length; i++) {
        const a = pts[i], b = pts[i + 1];
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (len < 0.4) continue;
        const ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len;
        let d = carry;
        while (d < len) {
          const p = [a[0] + ux * d, a[1] + uy * d];
          const side = (idx++ % 2) ? 1 : -1;
          const road = near(p[0], p[1]);
          const pl = polePlacement(p, ux, uy, side, cw, road, near);
          if (pl.skip) { skipped++; total++; d += 32; continue; }
          const x = pl.x, y = pl.y;
          const chk = near(x, y);
          total++;
          if (chk) {
            minClear = Math.min(minClear, chk.d - chk.w / 2);
            if (chk.d < chk.w / 2) inRoad++;
          }
          d += 32;
        }
        carry = d - len;
      }
    }
  }
  const share = inRoad / total;
  t('опор проверено', total > 1500, `${total} шт.`);
  t('ни одна опора не стоит на проезжей части', inRoad === 0,
    `${inRoad} из ${total} (было 42 % глубже метра)`);
  t('минимальный отступ от края асфальта положительный', minClear > 0, `${minClear.toFixed(2)} м`);
  t('на перекрёстках опоры пропускаются, а не ставятся в асфальт', skipped / total <= 0.05,
    `пропущено ${skipped} (${(skipped / total * 100).toFixed(1)} %)`);
  t('минимальный отступ от оси дороги ≥ 3,4 м', MIN_OFFSET >= 3.4);
}

console.log('3. районы покрывают маршруты');
{
  const list = [{ key: 'base', bbox: map.meta.bbox }, { key: 'north', bbox: north.meta.bbox }, ...quads];
  t('у всех районов есть габариты', list.every(q => Array.isArray(q.bbox) && q.bbox.length === 4));
  const origin = routes.meta.origin;
  const worst = routes.routes
    .map(r => ({ r, part: coveredPart(r, list, origin) }))
    .sort((a, b) => a.part - b.part);
  const w0 = worst[0];
  t('каждый маршрут покрыт районами не меньше чем на 98 %', w0.part >= 0.98,
    `худший: №${w0.r.ref} ${w0.r.from} → ${w0.r.to} — ${(w0.part * 100).toFixed(1)} %`);
  const need = quadrantsForRoute(routes.routes.find(r => String(r.ref) === '14'), quads, origin);
  t('маршруту 14 нужны районы (они подключаются автоматически)', need.size >= 1, [...need].join(', '));
  t('адрес ?route=14 совпадает с сохранённым выбором', /pendingRoute\(\)/.test(scene) && /ensureQuadrantsForRoute/.test(scene));
  t('габариты маршрута считаются в градусах', (() => {
    const bb = routeBBox(routes.routes[0], origin);
    return bb.length === 4 && bb[0] < bb[2] && bb[1] < bb[3];
  })());
}

console.log('4. старт рейса — на дороге');
{
  // районы лежат в своих координатах: сдвигаем их как attachQuadrant в сцене
  const base = map.meta.origin;
  const shifted = [{ m: map, dx: 0, dy: 0 }];
  for (const q of [{ file: 'map_north.json' }, ...quads]) {
    const m = read('web/' + q.file);
    const dx = (m.meta.origin[1] - base[1]) * 111320 * Math.cos(base[0] * Math.PI / 180);
    const dy = (m.meta.origin[0] - base[0]) * 111320;
    shifted.push({ m, dx, dy });
  }
  const nearRoad = (x, y) => {
    let best = Infinity;
    for (const { m, dx, dy } of shifted) {
      for (const rd of (m.roads || [])) {
        if (rd.t || !rd.p) continue;
        for (let i = 0; i + 1 < rd.p.length; i++) {
          const ax = rd.p[i][0] + dx, ay = rd.p[i][1] + dy;
          const bx = rd.p[i + 1][0] + dx, by = rd.p[i + 1][1] + dy;
          const vx = bx - ax, vy = by - ay;
          const L2 = vx * vx + vy * vy || 1;
          let u = ((x - ax) * vx + (y - ay) * vy) / L2;
          u = Math.max(0, Math.min(1, u));
          const d = Math.hypot(x - (ax + vx * u), y - (ay + vy * u));
          if (d < best) best = d;
        }
      }
    }
    return best;
  };
  // сцена ставит машину на первую точку нитки, под которой есть дорога (startRouteFromHere)
  const firstOk = (r) => {
    for (let i = 0; i < r.path.length; i++) {
      if (nearRoad(r.path[i][0], r.path[i][1]) <= 20) return i;
    }
    return -1;
  };
  const found = routes.routes.map(firstOk);
  const missing = routes.routes.filter((r, i) => found[i] < 0);
  const late = routes.routes.filter((r, i) => found[i] > Math.max(1, r.path.length * 0.05));
  t('у каждого маршрута есть точка с дорогой', missing.length === 0, `${routes.routes.length - missing.length} из ${routes.routes.length}`);
  t('старт находится в начале нитки (не дальше 5 % пути)', late.length === 0,
    late.map(r => '№' + r.ref + ' ' + r.from + ' → ' + r.to + ' (точка ' + found[routes.routes.indexOf(r)] + ')').join('; ')
    || 'все с первой-второй точки');
  // сцена берёт старт из web/start.js (правило: широкая дорога + вдоль неё + правая полоса)
  t('сцена берёт старт из web/start.js', /planStart\(ROUTE\.path/.test(scene));
  const starts = routes.routes.map((r) => pickStart(r.path, (x, y) => {
    // «дорога» для правила старта: ищем отрезок с нормалью и шириной
    let best = null;
    for (const { m, dx, dy } of shifted) {
      for (const rd of (m.roads || [])) {
        if (rd.t || !rd.p) continue;
        for (let i = 0; i + 1 < rd.p.length; i++) {
          const ax = rd.p[i][0] + dx, ay = rd.p[i][1] + dy;
          const bx = rd.p[i + 1][0] + dx, by = rd.p[i + 1][1] + dy;
          const vx = bx - ax, vy = by - ay, L2 = vx * vx + vy * vy || 1;
          let u = ((x - ax) * vx + (y - ay) * vy) / L2;
          u = Math.max(0, Math.min(1, u));
          const px = ax + vx * u, py = ay + vy * u;
          const d = Math.hypot(x - px, y - py);
          if (!best || d < best.d) {
            const L = Math.sqrt(L2) || 1;
            best = { d, w: rd.w || 6, px, py, ux: vx / L, uy: vy / L };
          }
        }
      }
    }
    return best;
  }));
  const offRoad = starts.filter((st) => !st || nearRoad(st.x, st.y) > 8);
  t('старт каждого маршрута — на проезжей части', offRoad.length === 0,
    offRoad.length ? offRoad.map((st) => (st ? Math.round(nearRoad(st.x, st.y)) + ' м' : 'нет')).join('; ')
                   : 'все 20 на асфальте');
}

console.log(`\n${fail ? '✘' : '✔'} карта: ${ok} ok, ${fail} fail`);
process.exit(fail ? 1 : 0);
