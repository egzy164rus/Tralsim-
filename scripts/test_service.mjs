/* Тесты расписания, табло остановок и зимней уборки — без браузера и GPU.

   Запуск:  node scripts/test_service.mjs [--json report.json]

   Проверяет:
     1. расписание рейса: монотонное время по остановкам, интервал по номеру
        маршрута, отклонение по графику и статус пунктуальности;
     2. табло остановки: шапка с номерами, 4 ближайших отправления, часы смены;
     3. пунктуальность в карьере: премия, когда почти все остановки по графику;
     4. зимнюю уборку: машина едет по нитке, сугробы вдоль неё тают,
        посыпанная полоса поднимает сцепление, а без неё — скользко.
*/
import fs from 'node:fs';
import path from 'node:path';
import {
  createSchedule, scheduleDelta, punctualityStatus, formatDelta, formatClock,
  nextDepartures, punctualitySummary, headway, STATUS_TEXT, SHIFT_START,
} from '../web/schedule.js';
import { boardLines, clockText } from '../web/stopsign.js';
import { createWinterService, winterSummary, ICE_GRIP, SAND_GRIP } from '../web/winter.js';
import { createRouteSession } from '../web/route.js';
import { createTrip, emptyCareer, rankFor } from '../web/career.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const readJSON = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));

let ok = 0;
const fails = [];
function check(name, cond, extra = '') {
  if (cond) { ok++; console.log('  ✔', name, extra); }
  else { fails.push(name); console.log('  ✘', name, extra); }
}

const routes = readJSON('web/routes.json').routes;
const session = createRouteSession(routes[0]);

/* ------------------------------------------------ 1. расписание */
console.log('\nрасписание');
const sch = createSchedule(session.route);
check('расписание создано', !!sch && sch.stops.length > 5, `${sch ? sch.stops.length : 0} остановок`);
check('старт смены 5:30', formatClock(sch.start) === '05:30', formatClock(sch.start));
check('интервал по номеру маршрута', sch.headway === headway(session.route.ref),
  `${session.route.ref} → ${Math.round(sch.headway / 60)} мин`);

let mono = true;
for (let i = 1; i < sch.stops.length; i++) if (sch.stops[i].t <= sch.stops[i - 1].t) mono = false;
check('время по остановкам растёт', mono);

const t0 = sch.timeAt(0), tEnd = sch.timeAt(session.route.total);
check('время в конце рейса больше, чем в начале', tEnd > t0, `${formatClock(t0)} → ${formatClock(tEnd)}`);
check('рейс дольше 30 минут', tEnd - t0 > 1800, `${Math.round((tEnd - t0) / 60)} мин`);

// если ехать строго по графику — отклонение ноль на каждой остановке
let worst = 0;
for (const st of sch.stops) {
  const elapsedPlanned = sch.timeAt(st.s) - sch.start;
  worst = Math.max(worst, Math.abs(scheduleDelta(sch, elapsedPlanned, st.s)));
}
check('идеальный ход → отклонение ~0', worst < 0.5, worst.toFixed(3) + ' с');

check('опоздание на 3 минуты — статус «опоздание»',
  punctualityStatus(scheduleDelta(sch, 180 + (sch.timeAt(1000) - sch.start), 1000)) === 'late');
check('в пределах 90 с — «по графику»', punctualityStatus(60) === 'on-time');
check('раньше графика — свой статус', punctualityStatus(-200) === 'early');
check('тексты статусов заполнены', Object.values(STATUS_TEXT).every(Boolean), Object.values(STATUS_TEXT).join(' · '));
check('формат отклонения', formatDelta(95) === '+1:35' && formatDelta(-40) === '−0:40',
  `${formatDelta(95)} / ${formatDelta(-40)}`);
check('формат часов через сутки', formatClock(86400 + 5 * 3600 + 7 * 60) === '05:07');

const dep = nextDepartures(sch, 3, SHIFT_START, 4);
check('4 ближайших отправления', dep.length === 4, dep.join(', '));
check('отправления по возрастанию', dep.every((v, i) => i === 0 || v > dep[i - 1]), dep.join(', '));

/* ------------------------------------------------ 2. табло остановки */
console.log('\nтабло остановки');
const stopName = session.route.stops[2].n;
const lines = boardLines({
  name: stopName, routes: ['10', '14', '25'], schedule: sch, stopIndex: 2, now: SHIFT_START,
});
check('табло вернуло поля', !!lines && !!lines.title && !!lines.routes && !!lines.times,
  JSON.stringify(lines));
check('в шапке номера маршрутов', lines.routes.includes('10'), lines.routes);
check('название остановки на табло', lines.title === stopName, lines.title);
check('интервал написан словами', /каждые \d+ мин/.test(lines.interval), lines.interval);
check('на табло 4 времени', lines.times.length === 4, lines.times.join(' · '));
check('внизу подпись перевозчика', /Челябгортранс/.test(lines.footer), lines.footer);
check('clockText занят', typeof clockText === 'function');

/* ------------------------------------------------ 3. пунктуальность в карьере */
console.log('\nкарьера и пунктуальность');
const trip = createTrip(session.route, emptyCareer());
check('noteArrival есть', typeof trip.noteArrival === 'function');
for (let i = 0; i < 6; i++) trip.noteArrival(10 * i);        // все в пределах 90 с
const res = trip.finish();
const bonus = trip.trip.events.some(e => /по расписанию/.test(e.reason));
check('премия за рейс по расписанию', bonus, JSON.stringify(trip.trip.punctual));
check('сводка пунктуальности посчитана',
  res.punctual && res.punctual.onTime === 6, JSON.stringify(res.punctual));
check('сводка текстом', punctualitySummary(res.punctual).text.includes('%'),
  punctualitySummary(res.punctual).text);
const badTrip = createTrip(session.route, emptyCareer());
for (let i = 0; i < 6; i++) badTrip.noteArrival(400);
badTrip.finish();
check('при опозданиях премии нет',
  !badTrip.trip.events.some(e => /по расписанию/.test(e.reason)));

/* ------------------------------------------------ 4. зимняя уборка */
console.log('\nзимняя уборка');
const pathPts = session.route.path;
const piles = [];
for (let i = 0; i < 60; i++) {
  const k = Math.floor(Math.random() * (pathPts.length - 1));
  const a = pathPts[k], b = pathPts[k + 1];
  const u = Math.random();
  const nx = -(b[1] - a[1]), ny = b[0] - a[0];
  const L = Math.hypot(nx, ny) || 1;
  piles.push({
    x: a[0] + (b[0] - a[0]) * u + (nx / L) * 6 * (Math.random() < 0.5 ? 1 : -1),
    y: a[1] + (b[1] - a[1]) * u + (ny / L) * 6 * (Math.random() < 0.5 ? 1 : -1),
    s: 1, cleared: 0,
  });
}
const svc = createWinterService({ path: pathPts, piles, speed: 6.5, startS: 0 });
const start = svc.update(0);
check('машина стоит на нитке', Math.abs(start.x - pathPts[0][0]) < 1 && Math.abs(start.y - pathPts[0][1]) < 1,
  `${start.x.toFixed(0)}, ${start.y.toFixed(0)}`);

let t = 0;
while (t < 600) { svc.update(0.5); t += 0.5; }
const sum = winterSummary(svc);
check('за 10 минут часть сугробов убрана', sum.done > 0, sum.text);
check('машина проехала по маршруту', svc.progress() > 0 || svc.state.laps > 0,
  `прогресс ${(svc.progress() * 100).toFixed(0)} %, кругов ${svc.state.laps}`);

const p0 = pathPts[0];
check('на посыпанной полосе сцепление выше', svc.gripAt(p0[0], p0[1]) === SAND_GRIP, String(svc.gripAt(p0[0], p0[1])));
const farX = p0[0] + 500, farY = p0[1] + 500;
check('вдали от нитки — скользко', svc.gripAt(farX, farY, ICE_GRIP) === ICE_GRIP, String(ICE_GRIP));
check('сцепление в допустимом диапазоне', ICE_GRIP < 1 && SAND_GRIP > 1, `${ICE_GRIP} … ${SAND_GRIP}`);

// весь снег убирается за несколько кругов
const svc2 = createWinterService({ path: pathPts, piles, speed: 40, startS: 0 });
for (let i = 0; i < 20000; i++) svc2.update(0.5);
check('за долгую смену убраны все сугробы', svc2.remaining() === 0, winterSummary(svc2).text);

/* ------------------------------------------------ итог */
const out = path.join('/tmp', 'test_service_report.json');
fs.writeFileSync(out, JSON.stringify({ ok, fail: fails.length, fails }, null, 2));
console.log(`\n${fails.length ? '✘' : '✔'} расписание, табло и зимняя уборка: ${ok} ok, ${fails.length} fail`);
if (fails.length) { console.log('  провалы:', fails.join('; ')); process.exit(1); }
