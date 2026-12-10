/* Маршруты троллейбуса: проекция на нитку, остановки, объявления.
 *
 * Данные — web/routes.json (scripts/fetch_routes.py из OSM: 20 направлений,
 * маршруты 5, 7, 10, 12, 14, 16, 17, 19, 25 с реальным порядком остановок).
 *
 * Логика нарочно без Three.js и DOM: её проверяет scripts/test_route.mjs.
 */

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export function pathLengths(path) {
  const cum = [0];
  for (let i = 1; i < path.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]));
  }
  return cum;
}

/** Проекция точки на ломаную: расстояние вдоль пути, боковое смещение, точка на пути.
 *  prevS + weight — «непрерывность»: на самопересекающихся маршрутах (туда-обратно)
 *  предпочитаем сегмент рядом с предыдущим положением, а не просто ближайший. */
export function projectOnPath(path, cum, x, y, prevS = undefined, weight = 0.4) {
  let best = { s: 0, lateral: 1e9, px: path[0][0], py: path[0][1], seg: 0 };
  let bestScore = 1e18;
  for (let i = 0; i < path.length - 1; i++) {
    const [x1, y1] = path[i], [x2, y2] = path[i + 1];
    const dx = x2 - x1, dy = y2 - y1;
    const L2 = dx * dx + dy * dy || 1e-9;
    const t = clamp(((x - x1) * dx + (y - y1) * dy) / L2, 0, 1);
    const px = x1 + dx * t, py = y1 + dy * t;
    const lateral = Math.hypot(x - px, y - py);
    const s = cum[i] + Math.sqrt(L2) * t;
    const score = lateral + (prevS === undefined ? 0 : weight * Math.abs(s - prevS));
    if (score < bestScore) {
      bestScore = score;
      best = { s, lateral, px, py, seg: i };
    }
  }
  return best;
}

/** Готовит маршрут: длины, положение остановок вдоль пути, индекс. */
export function prepareRoute(route) {
  const path = route.path;
  const cum = pathLengths(path);
  const total = cum[cum.length - 1];
  const stops = [];
  let prev = 0;
  for (const st of route.stops || []) {
    const pr = projectOnPath(path, cum, st.x, st.y);
    // остановка «в стороне» (платформа у другой стороны улицы) — всё равно привязываем
    stops.push({ n: st.n || 'Остановка', x: st.x, y: st.y, s: pr.s, lateral: pr.lateral });
    prev = pr.s;
  }
  // порядок движения: сортируем по пути, но сохраняем исходный порядок OSM как приоритет
  stops.sort((a, b) => a.s - b.s);
  return { ...route, path, cum, total, stops };
}

/** Сессия вождения по маршруту: следующая остановка, двери, сход с маршрута. */
export function createRouteSession(route, opts = {}) {
  const cfg = {
    arriveRadius: opts.arriveRadius ?? 20,      // м до остановки, чтобы считать «приехали»
    arriveSpeed: opts.arriveSpeed ?? 1.5,       // м/с: на ходу мимо не останавливаемся
    doorsTime: opts.doorsTime ?? 8,             // с: стоянка с открытыми дверями
    departGap: opts.departGap ?? 14,            // м после остановки — «поехали»
    offRoute: opts.offRoute ?? 55,              // м бокового смещения — сход с маршрута
    offRouteTime: opts.offRouteTime ?? 2.5,     // с, чтобы не мигать на перекрёстках
  };
  const R = prepareRoute(route);
  const state = {
    route: R, s: 0, lateral: 0, stopIndex: 0, arrived: null, doors: 0,
    offRoute: false, offTimer: 0, passed: [], skipped: [], cursor: 0, announcements: [], done: false,
  };
  let lastS = 0;

  function nextStop() {
    for (let i = 0; i < R.stops.length; i++) {
      if (R.stops[i].s > state.s + 1.0) return i;
    }
    return R.stops.length - 1;
  }

  /** Ставит автобус на маршрут в ближайшую точку (старт режима или возврат). */
  function snap(x, y) {
    const pr = projectOnPath(R.path, R.cum, x, y);
    state.s = pr.s; state.lateral = pr.lateral; lastS = pr.s;
    state.stopIndex = nextStop();
    return pr;
  }

  function update(x, y, speed, dt) {
    const events = [];
    // проекция «с памятью»: держимся своей нитки на самопересечениях
    const pr = projectOnPath(R.path, R.cum, x, y, lastS);
    const ahead = pr.s - lastS;
    if (Math.abs(ahead) <= 80) state.s = clamp(pr.s, 0, R.total);
    else state.s = clamp(state.s + Math.sign(ahead) * 80, 0, R.total);
    lastS = state.s;
    state.lateral = pr.lateral;

    // сход с маршрута
    if (pr.lateral > cfg.offRoute) state.offTimer += dt;
    else state.offTimer = Math.max(0, state.offTimer - dt * 2);
    const wasOff = state.offRoute;
    state.offRoute = state.offTimer > cfg.offRouteTime;
    if (state.offRoute !== wasOff) events.push(state.offRoute ? 'offroute' : 'onroute');

    // двери
    if (state.doors > 0) {
      state.doors = Math.max(0, state.doors - dt);
      if (state.doors === 0) events.push('doorsclose');
    }

    // приближение к остановке: смотрим и следующую, и предыдущую (уже проезжаемую)
    const idx = nextStop();
    state.stopIndex = idx;
    let cand = null;
    for (const i of [idx - 1, idx]) {
      if (i < 0 || i >= R.stops.length) continue;
      const d = Math.abs(R.stops[i].s - state.s);
      if (!cand || d < cand.d) cand = { i, d };
    }
    if (cand && state.doors === 0 && state.arrived !== cand.i) {
      if (cand.d < cfg.arriveRadius && Math.abs(speed) < cfg.arriveSpeed) {
        state.arrived = cand.i;
        state.doors = cfg.doorsTime;
        if (!state.passed.includes(cand.i)) state.passed.push(cand.i);
        events.push('arrive');
      }
    }
    // прошли остановку, не открыв двери — это пропуск
    while (state.cursor < R.stops.length && state.s > R.stops[state.cursor].s + cfg.departGap) {
      if (!state.passed.includes(state.cursor)) {
        state.skipped.push(state.cursor);
        events.push('skip');
      }
      state.cursor++;
    }

    // уехали от остановки
    if (state.arrived !== null) {
      const st = R.stops[state.arrived];
      if (st && state.s > st.s + cfg.departGap && state.doors === 0) {
        state.arrived = null;
        events.push('depart');
      }
    }
    if (state.stopIndex >= R.stops.length - 1 && state.s > R.total - 5) {
      if (!state.done) { state.done = true; events.push('finish'); }
    }
    return events;
  }

  function nextInfo() {
    const i = state.stopIndex;
    const st = R.stops[i];
    if (!st) return { index: 0, count: R.stops.length, name: '—', dist: 0, passedCount: 0 };
    return {
      index: i, count: R.stops.length, name: st.n,
      dist: Math.max(0, st.s - state.s), passedCount: state.passed.length,
      progress: R.total ? state.s / R.total : 0,
    };
  }

  return { state, route: R, snap, update, nextInfo, nextStop };
}

/** Маршруты, у которых в загруженной зоне есть остановки — для списка в панели. */
export function routesInArea(doc, minStops = 3) {
  const list = (doc && doc.routes ? doc.routes : []).filter(r => (r.inArea || 0) >= minStops);
  list.sort((a, b) => (b.inArea || 0) - (a.inArea || 0));
  return list;
}

export function routeLabel(r) {
  return `№${r.ref} · ${r.from} → ${r.to}`;
}
