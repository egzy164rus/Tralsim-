/* Где ставить опору контактной сети.
 *
 * Раньше опора отступала от оси на «ширину нитки провода» из OSM (w/2 + 0,7). Эта ширина
 * часто больше реальной проезжей части — и 42 % опор оказывались на асфальте.
 * Теперь опора ставится сбоку от дороги и проверяется по всем дорогам рядом: идём от оси
 * шагами наружу и берём первое место, где нет проезжей части. Чистая функция,
 * проверяется scripts/test_map.mjs на реальных данных карты.
 */

/** Минимальный отступ от оси дороги (м). */
export const MIN_OFFSET = 3.4;
/** Ширина обочины между краем проезжей части и опорой (м). */
export const SHOULDER = 1.2;
/** Насколько далеко от оси ищем свободное место под опору (м). */
export const MAX_OFFSET = 14;

/**
 * Куда ставить опору.
 * Правило: отойди от оси дороги за бордюр, а если там проезжая часть поперечной улицы —
 * отойди вдоль улицы на пару метров в поисках свободного места (так делают и в жизни).
 *
 * @param {number[]} p точка на оси нитки провода (метры карты)
 * @param {number} ux,uy   единичный вектор вдоль нитки
 * @param {number} side    +1 / −1 — с какой стороны ставить опору
 * @param {number} corridorW ширина нитки провода из OSM
 * @param {null|{d,w,nx,ny,px,py}} road ближайшая дорога
 * @param {(x:number,y:number)=>({d:number,w:number}|null)} [clearAt] проверка «нет ли здесь асфальта»
 * @returns {{x:number,y:number,w:number,wide:boolean,offset:number,along:number}}
 */
export function polePlacement(p, ux, uy, side, corridorW, road, clearAt) {
  const useRoad = road && road.d <= 12;
  const nx = useRoad ? road.nx : -uy;
  const ny = useRoad ? road.ny : ux;

  // с какой стороны от оси дороги уже находится точка нитки
  let s = side;
  if (useRoad) {
    const rel = (p[0] - road.px) * road.nx + (p[1] - road.py) * road.ny;
    if (Math.abs(rel) > 1.0) s = Math.sign(rel);
  }

  const base = useRoad ? Math.max(road.w / 2 + SHOULDER, MIN_OFFSET) : corridorW / 2 + 0.7;
  const clear = (x, y) => {
    if (!clearAt) return true;
    const r = clearAt(x, y);
    return !r || r.d >= r.w / 2 + 0.6;
  };

  /* 1) точка у бордюра;
   * 2) если мешает поперечная улица — сдвиг вдоль нитки (2, 4, 6 м);
   * 3) если и там асфальт (перекрёсток, развязка) — поиск по кольцу вокруг: перебираем
   *    направления ±70° от нормали и расстояния до 4 м дальше бордюра, берём ближайшее место,
   *    где под опорой нет проезжей части. */
  for (let step = 0; step <= 6; step++) {
    for (const dir of step === 0 ? [0] : [1, -1]) {
      const along = dir * step * 2;
      const x = p[0] + nx * base * s + ux * along;
      const y = p[1] + ny * base * s + uy * along;
      if (clear(x, y)) return { x, y, w: base * 2, wide: base >= 6.0, offset: base, along, skip: false };
    }
  }

  const phi0 = Math.atan2(ny * s, nx * s);
  let bestPt = null, bestCost = Infinity;
  for (let extra = 0; extra <= 8.001 && !bestPt; extra += 1) {
    for (const sign of [1, -1]) {                 // пробуем и свою сторону, и противоположную
      for (let a = -70; a <= 70; a += 10) {
        const phi = phi0 + sign * a * Math.PI / 180 + (sign < 0 ? Math.PI : 0);
        const r = base + extra;
        const x = p[0] + Math.cos(phi) * r;
        const y = p[1] + Math.sin(phi) * r;
        if (!clear(x, y)) continue;
        const cost = extra + Math.abs(a) * 0.02;
        if (cost < bestCost) { bestCost = cost; bestPt = { x, y, r }; }
      }
    }
  }
  if (bestPt) {
    return { x: bestPt.x, y: bestPt.y, w: bestPt.r * 2, wide: bestPt.r >= 6.0,
             offset: bestPt.r, along: 0, skip: false };
  }
  // совсем зажатое место (внутри перекрёстка): опору не ставим — лучше без неё, чем на асфальте
  return { x: p[0] + nx * base * s, y: p[1] + ny * base * s, w: base * 2,
           wide: base >= 6.0, offset: base, along: 0, skip: true };
}
