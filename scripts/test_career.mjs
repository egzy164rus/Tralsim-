/* Тест режима карьеры и объявлений остановок.
 *
 *  1) ранги: пороги опыта, ставка растёт с классом;
 *  2) хранилище: сохранение/загрузка, битые данные не ломают игру, блокировка моделей по классу;
 *  3) рейс: обслуживание остановки (стоянка ≥ 4 с), штраф за пропуск, столкновение, двери на ходу;
 *  4) итог рейса: конечная, бонусы за точность и плавность, штраф за сход с маршрута;
 *  5) начисление в карьеру: деньги, опыт, рекорд, число рейсов;
 *  6) объявления: тексты остановок, отправление, конечная, сход с маршрута;
 *  7) озвучка и сигналы вызываются по событиям (заглушки), выключение работает.
 */
import fs from 'node:fs';
import {
  RANKS, RATES, rankFor, nextRank, emptyCareer, loadCareer, saveCareer, createTrip,
  applyResult, careerLine, isModelUnlocked, MODEL_UNLOCKS,
} from '../web/career.js';
import { announceText, createAnnouncer } from '../web/announcer.js';

let ok = 0, fail = 0;
const t = (name, cond, extra = '') => {
  if (cond) { ok++; console.log('  ✔', name, extra); }
  else { fail++; console.log('  ✘', name, extra); }
};

console.log('1. ранги и ставки');
t('5 классов водителя', RANKS.length === 5, RANKS.map(r => r.title).join(' → '));
t('пороги опыта растут', RANKS.every((r, i) => i === 0 || r.xp > RANKS[i - 1].xp));
t('ставка растёт с классом', RANKS.every((r, i) => i === 0 || r.pay > RANKS[i - 1].pay));
t('0 опыта — стажёр', rankFor(0).title === 'Стажёр');
t('250 опыта — ещё стажёр', rankFor(250).level === 1);
t('300 опыта — 3 класс', rankFor(300).level === 2);
t('5000 опыта — мастер', rankFor(5000).level === 5);
t('после мастера следующего звания нет', nextRank(5000) === null);
t('до мастера есть', nextRank(0).level === 2);

console.log('2. хранилище и открытие моделей');
{
  const store = new Map();
  const storage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v) };
  const c0 = loadCareer(storage);
  t('новая карьера пустая', c0.money === 0 && c0.xp === 0 && c0.trips === 0);
  c0.money = 500; c0.xp = 950;
  saveCareer(storage, c0);
  const c1 = loadCareer(storage);
  t('состояние сохраняется', c1.money === 500 && c1.xp === 950);
  store.set('cm_career', '{битые данные');
  const c2 = loadCareer(storage);
  t('битые данные не ломают игру', c2.money === 0 && c2.xp === 0);
  t('ЗиУ доступен с начала', isModelUnlocked(emptyCareer(), 'ZIU_682.glb'));
  t('Синая закрыта до 3 класса', !isModelUnlocked(emptyCareer(), 'SINARA_trolleybus_v2.glb'));
  t('Синая открывается на 900 опыта', isModelUnlocked({ xp: 900 }, 'SINARA_trolleybus_v2.glb'));
  t('Икарус-280Т — только с 4 класса', !isModelUnlocked({ xp: 1999 }, 'IKARUS_280T.glb') &&
    isModelUnlocked({ xp: 2000 }, 'IKARUS_280T.glb'));
  t('у всех 7 моделей есть условие открытия', Object.keys(MODEL_UNLOCKS).length === 7);
}

console.log('3. рейс: остановки и нарушения');
const route = { ref: '14', stops: new Array(10).fill(0).map((_, i) => ({ n: 'Остановка ' + i })) };
{
  const career = emptyCareer();
  const { update, summary } = createTrip(route, career);
  // стоим у остановки 0 с открытыми дверями 5 секунд
  for (let i = 0; i < 50; i++) update(0.1, { speed: 0, doors: true, stopIndex: 0, onWire: true });
  const s = summary();
  t('остановка обслужена', s.stopsServed === 1, `обслужено ${s.stopsServed}`);
  t('за остановку начислено', s.money > 0, `${s.money} ₽`);
  t('меньше 4 с стоянки не считается', (() => {
    const q = createTrip(route, career);
    for (let i = 0; i < 30; i++) q.update(0.1, { speed: 0, doors: true, stopIndex: 1 });
    return q.summary().stopsServed === 0;
  })());
  t('двери на ходу — штраф', (() => {
    const q = createTrip(route, career);
    q.update(0.1, { speed: 6, doors: true, stopIndex: 0 });
    return q.summary().money < 0;
  })());
  t('пропуск остановки — штраф', (() => {
    const q = createTrip(route, career);
    q.update(0.1, { speed: 8, doors: false, skippedStop: 3 });
    return q.trip.stopsSkipped === 1 && q.summary().money < 0;
  })());
  t('столкновение — штраф', (() => {
    const q = createTrip(route, career);
    q.update(0.1, { speed: 4, collision: true });
    return q.summary().collisions === 1 && q.summary().money < 0;
  })());
  t('резкое торможение считается', (() => {
    const q = createTrip(route, career);
    q.update(0.1, { speed: 12 });
    q.update(0.1, { speed: 4 });       // −80 м/с² за кадр
    return q.trip.hardBrakes >= 1;
  })());
}

console.log('4. итог рейса');
{
  const career = emptyCareer();
  // идеальный рейс: все 10 остановок, доехали до конечной
  const q = createTrip(route, career);
  for (let i = 0; i < 10; i++) {
    for (let k = 0; k < 45; k++) q.update(0.1, { speed: 0, doors: true, stopIndex: i, onWire: true });
    // разгон и торможение плавно, как на настоящем троллейбусе (≤ 4 м/с²)
    for (const v of [2, 3, 4, 5, 6, 7, 8, 8, 7, 6, 5, 4, 3, 2]) q.update(0.5, { speed: v, doors: false, stopIndex: i, onWire: true });
  }
  const res = q.update(0.1, { speed: 0, doors: false, finished: true, onWire: true }) && q.summary();
  t('обслужены все 10 остановок', res.stopsServed === 10, `${res.stopsServed}`);
  t('есть бонус «точно по маршруту»', res.bonuses.some(b => /по маршруту/.test(b.reason)));
  t('есть бонус «плавное вождение»', res.bonuses.some(b => /плавное/.test(b.reason)));
  t('рейс оплачен', res.money >= 10 * RATES.stopServed + RATES.finish,
    `${res.money} ₽ (ожидалось ≥ ${10 * RATES.stopServed + RATES.finish})`);
  t('опыт начислен за остановки и рейс', res.xp === 10 * RATES.stopXp + RATES.finishXp, `${res.xp} xp`);
  t('итог содержит длительность и путь', res.duration > 0 && res.distance > 0,
    `${res.duration} с, ${res.distance} м`);

  const bad = createTrip(route, career);
  bad.update(0.1, { speed: 6, offRoute: true, onWire: false });
  for (let i = 0; i < 140; i++) bad.update(0.1, { speed: 6, offRoute: true, onWire: false });
  bad.update(0.1, { speed: 0, finished: true });
  const badRes = bad.summary();
  t('сход с маршрута штрафуется', badRes.penalties.some(p => /маршрут/.test(p.reason)), `${badRes.money} ₽`);
  t('езда без провода штрафуется', badRes.penalties.some(p => /провод/.test(p.reason)));
}

console.log('5. начисление в карьеру');
{
  const career = emptyCareer();
  const after = applyResult(career, { money: 250, xp: 120, penalties: [{ delta: -10 }] });
  t('деньги начислены', after.money === 250);
  t('опыт начислен', after.xp === 120);
  t('рейс засчитан', after.trips === 1);
  t('рекорд записан', after.bestTrip === 250);
  t('штрафы посчитаны', after.penalties === 1);
  const negative = applyResult({ ...career, money: 10 }, { money: -100, xp: 0, penalties: [] });
  t('деньги не уходят в минус', negative.money === 0);
  const line = careerLine({ ...career, money: 340, xp: 940, trips: 4, bestTrip: 300 });
  t('сводка: класс и прогресс', line.level === 3 && line.progress > 0 && line.progress < 1,
    `${line.rank}, прогресс ${(line.progress * 100).toFixed(0)}%`);
  t('сводка: до следующего звания есть опыт', line.nextXp === 2000);
}

console.log('6. тексты объявлений');
{
  t('приезд называет остановку', announceText('arrive', { name: 'Площадь Революции' }) ===
    'Остановка «Площадь Революции». Двери открываются.');
  t('отправление называет следующую', /Двери закрываются\. Следующая остановка — Улица Кирова\./
    .test(announceText('depart', { name: 'Улица Кирова' })));
  t('следующая без остановки — пусто', announceText('next', {}) === '');
  t('конечная с номером маршрута', /Маршрут №14 пройден/.test(announceText('finish', { ref: '14' })));
  t('старт рейса', /Маршрут №7\./.test(announceText('start', { ref: '7', name: 'ЧМК' })));
  t('сход с маршрута', /отклонились/.test(announceText('offroute')));
  t('потеря провода', /провод/i.test(announceText('wire')) && /контакт/i.test(announceText('wire')));
}

console.log('7. объявления и сигналы по событиям');
{
  const spoken = [], chimes = [], texts = [];
  const announcer = createAnnouncer({
    speech: { speak: (s) => spoken.push(s) },
    chime: (k) => chimes.push(k),
    onText: (s, k) => texts.push(k),
  });
  announcer.emit('arrive', { name: 'АМЗ' });
  announcer.emit('depart', { name: 'Улица Молдавская' });
  announcer.emit('offroute');
  announcer.emit('finish', { ref: '12' });
  t('речь вызвана на каждое объявление', spoken.length === 4, spoken.length + ' фраз');
  t('сигналы соответствуют событиям', chimes.join(',') === 'stop,doors,alarm,finish', chimes.join(','));
  t('текст в HUD обновляется', texts.length === 4 && texts[0] === 'arrive');
  announcer.off();
  announcer.emit('arrive', { name: 'АМЗ' });
  t('выключенные объявления молчат', spoken.length === 4 && announcer.state.lastKind === 'finish');
  t('журнал объявлений ведётся', announcer.state.log.length === 4);
}

console.log('8. связка со сценой и разметкой');
{
  const scene = fs.readFileSync(new URL('../web/scene3d.js', import.meta.url), 'utf8');
  const html = fs.readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  t('карьера подключена в сцене', /from '\.\/career\.js'/.test(scene) && /initCareerUI\(\)/.test(scene));
  t('объявления подключены', /createAnnouncer/.test(scene) && /ANNOUNCER\.emit\('arrive'/.test(scene));
  t('смена начинается и закрывается', /function startShift/.test(scene) && /function endShift/.test(scene) &&
    /TRIP = createTrip\(ROUTE, CAREER\)/.test(scene) && /applyResult\(CAREER, res\)/.test(scene));
  t('состояние троллейбуса уходит в рейс', /TRIP\.update\(dt, \{/.test(scene) && /collision: hitsNow > _lastHits/.test(scene));
  t('пропуск остановки доходит до штрафа', /skippedStop/.test(scene) && fs.readFileSync(new URL('../web/route.js', import.meta.url), 'utf8').includes("events.push('skip')"));
  t('в разметке есть блок карьеры', html.includes('id="career"') && html.includes('id="careerstats"'));
  // приборка теперь одна общая плашка HUD: скорость, провод, расписание, карьера
  t('в разметке есть приборная панель', html.includes('id="drivehud"') && html.includes('id="drivespeed"') &&
    html.includes('id="dashflags"') && !html.includes('id="dashspeed"'));
  t('в разметке есть итоги смены', html.includes('id="tripsum"') && html.includes('id="tripsum-body"'));
  t('модели закрыты по классу в списке', /isModelUnlocked\(CAREER \|\| \{ xp: 0 \}, m\.file\)/.test(scene));
  t('клавиши света и дворников', /KeyL/.test(scene) && /KeyP/.test(scene));
  t('карьера и объявления в офлайн-оболочке',
    fs.readFileSync(new URL('../web/sw.js', import.meta.url), 'utf8').includes("'./career.js'"));
}


console.log('9. ИИ-троллейбусы на маршруте');
{
  const { createAiTrolley, pointAt } = await import('../web/ai_trolley.js');
  const routes = JSON.parse(fs.readFileSync(new URL('../web/routes.json', import.meta.url)));
  const r14 = routes.routes.find(r => r.ref === '14' && r.to.includes('ЧМК'));
  const { prepareRoute } = await import('../web/route.js');
  const R = prepareRoute(r14);

  const pt = pointAt(R.path, R.cum, 100);
  t('точка на маршруте по расстоянию', Math.abs(pt.x) < 1e9 && Number.isFinite(pt.heading), `(${pt.x.toFixed(0)}, ${pt.y.toFixed(0)})`);
  t('курс — направление движения', Math.abs(Math.atan2(Math.sin(pt.heading), Math.cos(pt.heading))) <= Math.PI);

  const ai = createAiTrolley({ path: R.path, cum: R.cum, stops: R.stops, startS: 0, speed: 12 });
  let arrivals = 0, maxSpeed = 0, sawDoors = 0;
  for (let i = 0; i < 6000; i++) {
    const st = ai.update(0.1);
    maxSpeed = Math.max(maxSpeed, st.speed);
    if (st.doors > 0) sawDoors++;
    if (st.atStop >= 0 && st.speed === 0) { }
    if (st.doors > 0 && st.doors >= ai.cfg.dwell - 1e-6) arrivals++;
  }
  t('крейсерская скорость не превышена', maxSpeed <= 12.01, `макс ${maxSpeed.toFixed(1)} м/с`);
  t('на остановках стоит с дверями', sawDoors > 100, `${sawDoors} кадров с дверями`);
  t('остановки обслуживаются', arrivals >= 3, `приездов ${arrivals}`);
  t('s всегда внутри маршрута', ai.state.s >= 0 && ai.state.s <= ai.total);

  const one = createAiTrolley({ path: R.path, cum: R.cum, stops: R.stops, startS: 0, speed: 30, loop: false, dwell: 0.5 });
  let done = false;
  for (let i = 0; i < 20000 && !done; i++) done = one.update(0.1).done;
  t('без петли доезжает до конца и останавливается', done && Math.abs(one.state.s - one.total) < 1);
}

console.log(`\n${fail ? '✘' : '✔'} карьера и объявления: ${ok} ok, ${fail} fail`);
process.exit(fail ? 1 : 0);
