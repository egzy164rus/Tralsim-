/* Режим карьеры: смены, деньги, класс водителя, штрафы и бонусы.
 *
 * Чистая логика без DOM, Three.js и звука — её проверяет scripts/test_career.mjs.
 * Состояние хранится в localStorage (ключ cm_career), но модуль этого не требует:
 * хранилище передаётся снаружи (можно подставить заглушку).
 */
import { punctualityStatus } from './schedule.js';

export const RANKS = [
  { level: 1, xp: 0, title: 'Стажёр', pay: 1.0 },
  { level: 2, xp: 300, title: 'Водитель 3 класса', pay: 1.15 },
  { level: 3, xp: 900, title: 'Водитель 2 класса', pay: 1.3 },
  { level: 4, xp: 2000, title: 'Водитель 1 класса', pay: 1.5 },
  { level: 5, xp: 4000, title: 'Мастер участка', pay: 1.8 },
];

/** Ставки за рейс (₽ и опыт). */
export const RATES = {
  stopServed: 12,        // остановка обслужена (двери открывались, стоянка ≥ 4 с)
  stopXp: 8,
  dwell: 4,              // сколько секунд с открытыми дверями считается обслуживанием
  finish: 100,           // рейс доехал до конечной
  finishXp: 60,
  onRouteBonus: 50,      // меньше 5 с вне маршрута
  comfortBonus: 30,      // без резких торможений
  penaltySkip: 6,        // проехал остановку не остановившись
  penaltyCollision: 10,  // столкновение
  penaltyDoorsMoving: 15, // двери открыты на ходу
  penaltyOffRoute: 20,   // ушёл с маршрута (за рейс)
  penaltyWire: 5,
  scheduleBonus: 40,        // премия: рейс по расписанию
};

export function rankFor(xp) {
  let r = RANKS[0];
  for (const item of RANKS) if (xp >= item.xp) r = item;
  return r;
}

export function nextRank(xp) {
  return RANKS.find(item => item.xp > xp) || null;
}

export function emptyCareer() {
  return {
    version: 1,
    money: 0,
    xp: 0,
    trips: 0,
    bestTrip: 0,
    penalties: 0,
    lastTrip: null,
    // какие модели открыты: ЗиУ — с самого начала, остальные по классу
    unlocked: ['ZIU_682.glb'],
  };
}

/** Модели открываются с ростом класса (1 → 4). */
export const MODEL_UNLOCKS = {
  'ZIU_682.glb': 1,
  'IKARUS_260T.glb': 1,
  'TROLZA_5265.glb': 2,
  'TROLLINO_12.glb': 2,
  'CITYLINER_ELECTRIC_v1.glb': 3,
  'SINARA_trolleybus_v2.glb': 3,
  'IKARUS_280T.glb': 4,
};

export function isModelUnlocked(career, file) {
  const need = MODEL_UNLOCKS[file] || 1;
  return rankFor(career.xp).level >= need;
}

export function loadCareer(storage, key = 'cm_career') {
  try {
    const raw = storage && storage.getItem(key);
    if (raw) {
      const doc = JSON.parse(raw);
      if (doc && doc.version === 1) return { ...emptyCareer(), ...doc };
    }
  } catch (e) { /* битые данные — начинаем заново */ }
  return emptyCareer();
}

export function saveCareer(storage, career, key = 'cm_career') {
  try { storage && storage.setItem(key, JSON.stringify(career)); } catch (e) {}
  return career;
}

/* ------------------------------------------------------------------ рейс */

/** Рейс: считает обслуживание остановок, нарушения и итоговую оплату. */
export function createTrip(route, career, opts = {}) {
  const rates = { ...RATES, ...(opts.rates || {}) };
  const pay = rankFor(career ? career.xp : 0).pay;
  const trip = {
    route,
    started: 0,
    stopsTotal: (route && route.stops ? route.stops.length : 0),
    stopsServed: 0,
    stopsSkipped: 0,
    collisions: 0,
    doorsMoving: 0,
    offRouteTime: 0,
    noWireTime: 0,
    hardBrakes: 0,
    punctual: { onTime: 0, late: 0, early: 0, deltaSum: 0 },
    distance: 0,
    earnings: 0,
    events: [],
    finished: false,
    pay,
  };
  const served = new Set();
  let prevSpeed = 0;
  let dwellAt = -1;              // индекс остановки, где стоим с открытыми дверями
  let dwell = 0;
  let doorsOpenMoving = false;
  let offRouteWarned = false;
  let wireWarned = false;

  /** Отметка прибытия на остановку: отклонение от расписания в секундах. */
  function noteArrival(deltaSec) {
    if (!Number.isFinite(deltaSec)) return;
    const st = punctualityStatus(deltaSec);
    trip.punctual[st === 'on-time' ? 'onTime' : st]++;
    trip.punctual.deltaSum += deltaSec;
    return st;
  }

  function money(delta, reason) {
    trip.earnings += delta;
    if (delta !== 0) trip.events.push({ t: +trip.started.toFixed(1), delta, reason });
  }

  /** dt — секунды; ctx — состояние троллейбуса и сессии маршрута. */
  function update(dt, ctx = {}) {
    trip.started += dt;
    const speed = Math.abs(ctx.speed || 0);
    trip.distance += speed * dt;

    // резкое торможение
    const decel = (prevSpeed - speed) / Math.max(dt, 1e-3);
    if (decel > 4.5 && prevSpeed > 5) { trip.hardBrakes++; trip.events.push({ t: +trip.started.toFixed(1), delta: 0, reason: 'резкое торможение' }); }
    prevSpeed = speed;

    if (ctx.offRoute) {
      trip.offRouteTime += dt;
      if (!offRouteWarned) { offRouteWarned = true; trip.events.push({ t: +trip.started.toFixed(1), delta: 0, reason: 'сход с маршрута' }); }
    }

    if (ctx.onWire === false) trip.noWireTime += dt;

    // двери на ходу
    if (ctx.doors && speed > 1.5) {
      if (!doorsOpenMoving) {
        doorsOpenMoving = true;
        trip.doorsMoving++;
        money(-rates.penaltyDoorsMoving, 'двери открыты на ходу');
      }
    } else if (!ctx.doors) doorsOpenMoving = false;

    // обслуживание остановки: стоим у остановки с открытыми дверями нужное время
    const idx = ctx.stopIndex;
    if (ctx.doors && speed < 0.6 && typeof idx === 'number' && idx >= 0) {
      if (dwellAt !== idx) { dwellAt = idx; dwell = 0; }
      dwell += dt;
      if (dwell >= rates.dwell && !served.has(idx)) {
        served.add(idx);
        trip.stopsServed++;
        money(Math.round(rates.stopServed * pay), 'остановка обслужена');
      }
    } else if (dwellAt >= 0 && !ctx.doors) {
      dwellAt = -1; dwell = 0;
    }

    // проехали остановку не остановившись
    for (let i = (ctx.passedCount || 0); i < trip.stopsServed + trip.stopsSkipped; i++) { /* placeholder */ }
    if (typeof ctx.skippedStop === 'number' && !served.has(ctx.skippedStop)) {
      served.add(ctx.skippedStop);
      trip.stopsSkipped++;
      money(-rates.penaltySkip, 'остановка пропущена');
    }

    if (ctx.collision) {
      trip.collisions++;
      money(-rates.penaltyCollision, 'столкновение');
    }

    if (ctx.finished && !trip.finished) finish();
    return trip;
  }

  function finish() {
    if (trip.finished) return summary();
    trip.finished = true;
    money(Math.round(rates.finish * pay), 'рейс завершён');
    if (trip.offRouteTime < 5) money(Math.round(rates.onRouteBonus * pay), 'точно по маршруту');
    if (trip.hardBrakes === 0) money(Math.round(rates.comfortBonus * pay), 'плавное вождение');
    if (trip.offRouteTime >= 5) money(-rates.penaltyOffRoute, 'ушли с маршрута');
    if (trip.noWireTime > 10) money(-rates.penaltyWire, 'езда без провода');
    // пунктуальность: если почти все остановки взяты по графику — премия
    const served = trip.punctual.onTime + trip.punctual.late + trip.punctual.early;
    if (served >= 3 && trip.punctual.onTime / served >= 0.8) {
      money(Math.round((rates.scheduleBonus || 40) * pay), 'рейс по расписанию');
    }
    return summary();
  }

  function summary() {
    const moneyEarned = Math.round(trip.earnings);
    const xp = trip.stopsServed * rates.stopXp + (trip.finished ? rates.finishXp : 0);
    return {
      money: moneyEarned,
      xp,
      punctual: { ...trip.punctual },
      stopsServed: trip.stopsServed,
      stopsTotal: trip.stopsTotal,
      stopsSkipped: trip.stopsSkipped,
      collisions: trip.collisions,
      distance: Math.round(trip.distance),
      duration: Math.round(trip.started),
      penalties: trip.events.filter(e => e.delta < 0),
      bonuses: trip.events.filter(e => e.delta > 0),
    };
  }

  return { trip, update, finish, summary, noteArrival };
}

/** Начисляет итог рейса в карьеру и возвращает обновлённое состояние. */
export function applyResult(career, result) {
  const c = { ...career };
  c.money = Math.max(0, Math.round(c.money + result.money));
  c.xp = Math.max(0, Math.round(c.xp + result.xp));
  c.trips += 1;
  c.bestTrip = Math.max(c.bestTrip || 0, result.money);
  c.penalties = (c.penalties || 0) + (result.penalties ? result.penalties.length : 0);
  c.lastTrip = result;
  return c;
}

/** Короткая сводка для интерфейса. */
export function careerLine(career) {
  const rank = rankFor(career.xp || 0);
  const next = nextRank(career.xp || 0);
  return {
    money: Math.round(career.money || 0),
    rank: rank.title,
    level: rank.level,
    xp: Math.round(career.xp || 0),
    nextXp: next ? next.xp : null,
    progress: next ? Math.min(1, (career.xp - rank.xp) / (next.xp - rank.xp)) : 1,
    trips: career.trips || 0,
    best: career.bestTrip || 0,
  };
}
