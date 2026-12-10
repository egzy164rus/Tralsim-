/* Расписание движения: интервалы, время по остановкам, пунктуальность.
 *
 * Чистая математика без DOM и Three.js — проверяется scripts/test_service.mjs.
 * Расписание строится для конкретного маршрута: время хода по нитке + стоянка на остановках.
 */

/** Интервал движения по номеру маршрута, секунды (реалистичные для Челябинска). */
export const HEADWAY = {
  5: 8 * 60, 7: 6 * 60, 10: 10 * 60, 12: 9 * 60, 14: 7 * 60,
  16: 12 * 60, 17: 6 * 60, 19: 10 * 60, 25: 15 * 60,
};
export const DEFAULT_HEADWAY = 8 * 60;

/** Первый рейс смены — 5:30. */
export const SHIFT_START = 5 * 3600 + 30 * 60;

export function headway(ref) {
  const n = parseInt(String(ref || '').replace(/[^0-9]/g, ''), 10);
  return HEADWAY[n] || DEFAULT_HEADWAY;
}

/** Время хода по маршруту: средняя скорость 4,4 м/с (~16 км/ч) + стоянки. */
export function runTime(length, stops, opts = {}) {
  const speed = opts.speed || 4.4;
  const dwell = opts.dwell || 25;
  return length / speed + (stops || 0) * dwell;
}

/**
 * Расписание маршрута.
 * @param {{length:number, stops:Array<{s:number,n:string}>, ref:string}} route
 * @returns {{ref,headway,total,start,stops:Array<{i,s,n,t}>,timeAt:(s:number)=>number}}
 */
export function createSchedule(route, opts = {}) {
  const stops = (route && route.stops) || [];
  const speed = opts.speed || 4.4;
  const dwell = opts.dwell || 25;
  const start = opts.start ?? SHIFT_START;
  const list = [];
  let t = start;
  let prevS = 0;
  for (let i = 0; i < stops.length; i++) {
    const s = Math.max(prevS, stops[i].s || 0);
    t += (s - prevS) / speed;
    list.push({ i, s, n: stops[i].n || ('Остановка ' + (i + 1)), t });
    t += dwell;                                   // стоянка
    prevS = s;
  }
  const total = runTime((route && route.length) || prevS, stops.length, { speed, dwell });

  /** Плановое время (секунды от начала суток) в точке нитки s. */
  function timeAt(s) {
    if (!list.length) return start + s / speed;
    if (s <= list[0].s) return list[0].t - (list[0].s - s) / speed;
    for (let i = 1; i < list.length; i++) {
      if (s <= list[i].s) {
        const a = list[i - 1], b = list[i];
        const travel = b.t - a.t - dwell;         // время хода между остановками
        const k = (s - a.s) / Math.max(1e-6, b.s - a.s);
        return a.t + dwell + travel * k;
      }
    }
    const last = list[list.length - 1];
    return last.t + dwell + (s - last.s) / speed;
  }

  return {
    ref: (route && route.ref) || '', headway: headway(route && route.ref),
    total, start, speed, dwell, stops: list, timeAt,
  };
}

/** Отклонение от графика в точке s: >0 — опоздание, <0 — раньше графика (секунды). */
export function scheduleDelta(schedule, elapsedSec, s) {
  return elapsedSec - (schedule.timeAt(s) - schedule.start);
}

/** Статус пунктуальности по отклонению. */
export function punctualityStatus(delta, onTimeWindow = 90) {
  if (Math.abs(delta) <= onTimeWindow) return 'on-time';
  return delta > 0 ? 'late' : 'early';
}

export const STATUS_TEXT = {
  'on-time': 'по графику',
  late: 'опоздание',
  early: 'раньше графика',
};

/** Человеческий текст отклонения: «+1:20», «−0:40». */
export function formatDelta(sec) {
  const v = Math.round(Math.abs(sec));
  const m = Math.floor(v / 60), s = v % 60;
  return (sec < 0 ? '−' : '+') + m + ':' + String(s).padStart(2, '0');
}

/** Секунды от начала суток → «ЧЧ:ММ». */
export function formatClock(sec) {
  const v = Math.round(((sec % 86400) + 86400) % 86400);
  const h = Math.floor(v / 3600), m = Math.floor((v % 3600) / 60);
  return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
}

/** Ближайшие отправления с остановки (для табло): массив «ЧЧ:ММ». */
export function nextDepartures(schedule, stopIndex, nowSec = SHIFT_START, count = 4) {
  const stop = schedule.stops[Math.max(0, Math.min(schedule.stops.length - 1, stopIndex))];
  if (!stop) return [];
  const out = [];
  const first = stop.t;
  // сдвигаем к ближайшему рейсу не раньше nowSec
  let t = first;
  if (nowSec > first) t = first + Math.ceil((nowSec - first) / schedule.headway) * schedule.headway;
  for (let k = 0; k < count; k++) out.push(formatClock(t + k * schedule.headway));
  return out;
}

/** Итог пунктуальности за рейс: доля «по графику» и текст для сводки. */
export function punctualitySummary(stats) {
  const n = (stats.onTime || 0) + (stats.late || 0) + (stats.early || 0);
  if (!n) return { share: 1, text: 'график не оценивался' };
  const share = (stats.onTime || 0) / n;
  const avg = (stats.deltaSum || 0) / n;
  return {
    share,
    text: `${Math.round(share * 100)} % по графику, среднее отклонение ${formatDelta(avg)}`,
  };
}
