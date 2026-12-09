/* Зимняя уборка: пескоразбрасыватель едет по нитке, чистит сугробы и посыпает дорогу.
 *
 * Чистая логика (без THREE): где сейчас машина, какие сугробы она убрала и где стало
 * сцепление лучше. Сцена рисует грузовик и масштабирует инстансы сугробов, а физика
 * получает множитель сцепления через DRIVE.setGrip().
 */

export const CLEAR_RADIUS = 16;      // м: на таком расстоянии сугроб считается убранным
export const SAND_RADIUS = 9;        // м: ширина посыпанной полосы
export const SAND_GRIP = 1.25;       // посыпано — тормозной путь короче
export const ICE_GRIP = 0.78;        // укатанный снег: тормозной путь длиннее
export const TRUCK_SPEED = 6.5;      // м/с, не спешит

/** Простая ломаная с накопленной длиной (чтобы ездить по нитке маршрута). */
function cumulative(path) {
  const cum = [0];
  for (let i = 1; i < path.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]));
  }
  return cum;
}

/** Точка на ломаной по расстоянию s. */
export function pointAt(path, cum, s) {
  const total = cum[cum.length - 1] || 0;
  const d = ((s % total) + total) % total;
  let i = 1;
  while (i < cum.length - 1 && cum[i] < d) i++;
  const a = path[i - 1], b = path[i];
  const seg = cum[i] - cum[i - 1] || 1;
  const k = (d - cum[i - 1]) / seg;
  return {
    x: a[0] + (b[0] - a[0]) * k,
    y: a[1] + (b[1] - a[1]) * k,
    heading: Math.atan2(b[1] - a[1], b[0] - a[0]),
  };
}

/**
 * @param {{path:number[][], piles:Array<{x:number,y:number,s:number}>, speed?:number, startS?:number}} opts
 *   piles — сугробы в координатах карты; в записи появится поле cleared (0…1)
 */
export function createWinterService(opts) {
  const path = opts.path || [];
  const cum = cumulative(path);
  const total = cum[cum.length - 1] || 0;
  const piles = opts.piles || [];
  const speed = opts.speed || TRUCK_SPEED;
  const state = {
    s: opts.startS || 0, x: 0, y: 0, heading: 0,
    cleared: 0, sanded: new Set(), active: false, laps: 0,
  };

  /** Обновление: машина едет, убирает сугробы рядом. */
  function update(dt) {
    if (!path.length) return { x: 0, y: 0, heading: 0, clearedNow: 0, touched: [], active: false };
    const before = state.s;
    state.s += speed * dt;
    if (state.s >= total) { state.s -= total; state.laps++; }
    const p = pointAt(path, cum, state.s);
    state.x = p.x; state.y = p.y; state.heading = p.heading;

    let clearedNow = 0;
    const touched = [];
    for (let i = 0; i < piles.length; i++) {
      const pile = piles[i];
      if (pile.cleared >= 1) continue;
      const d = Math.hypot(pile.x - p.x, pile.y - p.y);
      if (d > CLEAR_RADIUS) continue;
      // рядом с машиной тает быстро, чуть дальше — медленно
      const k = d < CLEAR_RADIUS * 0.5 ? 2.4 : 1.0;
      pile.cleared = Math.min(1, (pile.cleared || 0) + k * dt);
      touched.push(i);                       // сцена пересчитает масштаб инстанса
      if (pile.cleared >= 1) { state.cleared++; clearedNow++; }
    }
    state.sanded.add(Math.round(state.s / 10));
    return { x: p.x, y: p.y, heading: p.heading, clearedNow, touched, active: true,
             sanding: before !== state.s };
  }

  /**
   * Сцепление в точке: 1,25 на посыпанной полосе (где проехал разбрасыватель),
   * 0,92 на снегу, 1 — обычный асфальт.
   */
  function gripAt(x, y, base = 1) {
    if (!path.length) return base;
    // ближайшая точка нитки
    let best = Infinity;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1], b = path[i];
      const vx = b[0] - a[0], vy = b[1] - a[1];
      const L2 = vx * vx + vy * vy || 1;
      let u = ((x - a[0]) * vx + (y - a[1]) * vy) / L2;
      u = u < 0 ? 0 : u > 1 ? 1 : u;
      const d = Math.hypot(x - (a[0] + vx * u), y - (a[1] + vy * u));
      if (d < best) best = d;
    }
    if (best <= SAND_RADIUS) return SAND_GRIP;
    return base;
  }

  return {
    state, piles, path, cum, total,
    update, gripAt,
    progress: () => (total ? state.s / total : 0),
    remaining: () => piles.filter(p => (p.cleared || 0) < 1).length,
  };
}

/** Итог уборки для панели: сколько сугробов убрано из скольких. */
export function winterSummary(service) {
  const total = service.piles.length;
  const left = service.remaining();
  return {
    total, left, done: total - left,
    text: total ? `убрано ${total - left} из ${total} сугробов` : 'сугробов нет',
  };
}
