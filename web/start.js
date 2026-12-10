/* Где ставить троллейбус, когда начинается рейс.
 *
 * Раньше бралась первая точка нитки маршрута, под которой нашлась хоть какая-нибудь
 * дорога — в том числе 3,5-метровый служебный проезд или парковая дорожка. Машина
 * оказывалась в траве, поперёк дороги или внутри коллайдера остановки, и газ не вёл
 * ни к чему: корпус упирался и дёргался на месте.
 *
 * Теперь точка старта выбирается по правилам:
 *   1. под ниткой должна быть настоящая проезжая часть — ширина ≥ 7 м и остаётся
 *      не меньше 1,5 м асфальта сбоку от оси (полкорпуса + запас);
 *   2. направление нитки должно совпадать с направлением дороги (иначе это
 *      перекрёсток или примыкание, и машину поставит «поперёк»);
 *   3. ставим не на ось, а в центр правой полосы — по ходу рейса;
 *   4. точку проверяем на свободность (столбы, деревья, павильоны) и при нужде
 *      сдвигаем вдоль и поперёк нитки.
 *
 * Функции чистые: карту и поиск дороги передаём снаружи, поэтому модуль
 * проверяется в Node на реальных данных (scripts/test_start.mjs).
 */

/** Половина корпуса троллейбуса по ширине, м. */
export const BUS_HALF = 1.5;
/** Минимальная ширина проезжей части, где вообще можно начинать рейс, м. */
export const MIN_ROAD_W = 7;
/** Насколько нитка должна совпадать с дорогой по направлению (|cos|). */
export const MIN_AGREE = 0.86;

/**
 * Направление нитки в точке i по соседним точкам — так оно не «дёргается» на изломе.
 * @param {number[][]} path
 * @param {number} i
 * @returns {[number, number]} единичный вектор
 */
export function pathDir(path, i) {
  const a = path[Math.max(0, i - 1)], b = path[Math.min(path.length - 1, i + 1)];
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const L = Math.hypot(dx, dy) || 1;
  return [dx / L, dy / L];
}

/**
 * Выбрать точку старта.
 * @param {number[][]} path нитка маршрута (координаты карты, метры)
 * @param {(x:number,y:number)=>({d:number,w:number,px:number,py:number,ux:number,uy:number}|null)} nearestRoad
 * @returns {{x:number,y:number,heading:number,index:number,road:object,agree:number,fallback?:boolean}|null}
 */
export function pickStart(path, nearestRoad) {
  if (!path || path.length < 2) return null;
  let fallback = null;
  for (let i = 0; i < path.length - 1; i++) {
    const rd = nearestRoad(path[i][0], path[i][1]);
    if (!rd) continue;
    const clearance = rd.w / 2 - rd.d;
    const roomy = rd.w >= MIN_ROAD_W && clearance >= BUS_HALF + 0.6;
    const [tx, ty] = pathDir(path, i);
    const agree = Math.abs(rd.ux * tx + rd.uy * ty);
    if (roomy && agree >= MIN_AGREE) {
      const off = Math.min(rd.w / 4, 2.0);            // центр правой полосы
      return {
        x: rd.px + ty * off, y: rd.py - tx * off,     // правая сторона по ходу рейса
        heading: Math.atan2(-ty, tx), index: i, road: rd, agree,
      };
    }
    const score = (roomy ? 100 : 0) + agree * 10 + rd.w - rd.d * 2;
    if (!fallback || score > fallback.score) fallback = { score, i, rd, tx, ty };
  }
  if (!fallback) return null;
  const f = fallback;
  return {
    x: f.rd.px, y: f.rd.py, heading: Math.atan2(-f.ty, f.tx),
    index: f.i, road: f.rd, agree: 0, fallback: true,
  };
}

/**
 * Свободная точка рядом: коллайдеры остановок, столбов и деревьев стоят вплотную
 * к проезжей части, и машина, поставленная «на глаз», оказывалась внутри бокса.
 * @param {{x:number,y:number,heading:number}} start
 * @param {(x:number,z:number,heading:number)=>boolean} blocked проверка корпуса (координаты мира)
 * @returns {{x:number,y:number}|null}
 */
export function freeStartSpot(start, blocked) {
  const { x, y, heading } = start;
  if (!blocked(x, -y, heading)) return { x, y };
  const tx = Math.cos(heading), ty = -Math.sin(heading);   // вдоль корпуса, координаты карты
  const nx = -ty, ny = tx;                                 // поперёк
  for (const along of [4, -4, 8, -8, 14, -14, 22, -22]) {
    for (const side of [0, 2.5, -2.5, 5, -5]) {
      const px = x + tx * along + nx * side, py = y + ty * along + ny * side;
      if (!blocked(px, -py, heading)) return { x: px, y: py };
    }
  }
  return null;
}

/** Полный расчёт старта: выбор точки + проверка свободности. */
export function planStart(path, nearestRoad, blocked) {
  const st = pickStart(path, nearestRoad);
  if (!st) return null;
  const spot = blocked ? freeStartSpot(st, blocked) : { x: st.x, y: st.y };
  return { ...st, x: spot ? spot.x : st.x, y: spot ? spot.y : st.y, free: !!spot || !blocked };
}
