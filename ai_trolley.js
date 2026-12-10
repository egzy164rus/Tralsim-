/* ИИ-троллейбусы: едут по выбранному маршруту, тормозят на остановках, открывают двери.
 *
 * Логика отдельная от Three.js (проверяется в Node), сцена только рисует:
 * берёт из состояния s (метры от начала маршрута), скорость, поворот дверей.
 */

/** Точка и направление на пути по расстоянию s. */
export function pointAt(path, cum, s) {
  const total = cum[cum.length - 1];
  const d = Math.max(0, Math.min(total, s));
  let i = 0;
  while (i < cum.length - 2 && cum[i + 1] < d) i++;
  const segLen = cum[i + 1] - cum[i] || 1;
  const f = (d - cum[i]) / segLen;
  const x = path[i][0] + (path[i + 1][0] - path[i][0]) * f;
  const y = path[i][1] + (path[i + 1][1] - path[i][1]) * f;
  const dx = path[i + 1][0] - path[i][0];
  const dy = path[i + 1][1] - path[i][1];
  // курс в соглашении физики: 0 — на восток, дальше против часовой (map x, y-север)
  return { x, y, heading: Math.atan2(dy, dx), total };
}

/**
 * @param {object} opts path, cum, stops (с полем s), startS, speed, dwell, loop
 */
export function createAiTrolley(opts) {
  const path = opts.path;
  const cum = opts.cum;
  const stops = (opts.stops || []).slice().sort((a, b) => a.s - b.s);
  const total = cum[cum.length - 1];
  const cfg = {
    cruise: opts.speed ?? 11,          // м/с
    accel: opts.accel ?? 1.1,
    brake: opts.brake ?? 1.6,
    dwell: opts.dwell ?? 6,            // с на остановке
    stopDist: opts.stopDist ?? 14,     // начинаем тормозить за столько метров
    loop: opts.loop !== false,
  };
  const state = {
    s: Math.max(0, Math.min(total, opts.startS || 0)),
    speed: 0, doors: 0, atStop: -1, nextStop: 0, done: false, served: 0,
  };
  // индекс ближайшей остановки впереди
  const nextStopIndex = (s) => {
    for (let i = 0; i < stops.length; i++) if (stops[i].s > s + 1) return i;
    return stops.length;
  };
  state.nextStop = nextStopIndex(state.s);

  function update(dt) {
    const st = stops[state.nextStop];
    const distToStop = st ? st.s - state.s : Infinity;

    if (state.doors > 0) {                       // стоим, двери открыты
      state.doors = Math.max(0, state.doors - dt);
      state.speed = 0;
      if (state.doors === 0) {
        state.served++;
        state.nextStop = nextStopIndex(state.s + 1);
      }
    } else if (st && distToStop <= 0.5) {        // приехали
      state.doors = cfg.dwell;
      state.speed = 0;
      state.atStop = state.nextStop;
    } else {
      // целевая скорость: тормозим перед остановкой или едем крейсерской
      const target = st && distToStop < cfg.stopDist
        ? Math.max(0, (distToStop / cfg.stopDist) * cfg.cruise)
        : cfg.cruise;
      const rate = target > state.speed ? cfg.accel : cfg.brake;
      const diff = target - state.speed;
      state.speed += Math.sign(diff) * Math.min(Math.abs(diff), rate * dt);
      state.s = state.s + state.speed * dt;
      if (state.s >= total) {
        if (cfg.loop) { state.s = 0; state.served = 0; state.nextStop = nextStopIndex(0); }
        else { state.s = total; state.speed = 0; state.done = true; }
      }
    }
    return state;
  }

  function pose() {
    return pointAt(path, cum, state.s);
  }

  return { state, cfg, update, pose, stops, total };
}
