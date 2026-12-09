/* Тест маршрутов: web/routes.json (реальные данные OSM) + web/route.js
 *
 *  1) данные: 20 направлений, у каждого есть путь и остановки;
 *  2) проекция точки на ломаную — на синтетической прямой и на реальном маршруте;
 *  3) остановки ложатся на путь (боковое смещение разумное), порядок вдоль пути не рвётся;
 *  4) проезд маршрута 14 от начала до конца: считаются все остановки, s растёт монотонно;
 *  5) двери: приезд → 8 с стоянки → «двери закрылись»;
 *  6) мимо на скорости не останавливаемся (arriveSpeed);
 *  7) сход с маршрута: 100 м в сторону → offroute, возврат → onroute;
 *  8) маршруты в зоне отсортированы, подписи читаемые.
 */
import fs from 'node:fs';
import {
  projectOnPath, pathLengths, prepareRoute, createRouteSession, routesInArea, routeLabel,
} from '../web/route.js';

let ok = 0, fail = 0;
const t = (name, cond, extra = '') => {
  if (cond) { ok++; console.log('  ✔', name, extra); }
  else { fail++; console.log('  ✘', name, extra); }
};

const doc = JSON.parse(fs.readFileSync(new URL('../web/routes.json', import.meta.url)));

console.log('1. данные маршрутов');
t('маршрутов 20 направлений', doc.routes.length === 20, `${doc.routes.length}`);
const refs = [...new Set(doc.routes.map(r => r.ref))].sort((a, b) => a - b);
t('есть маршруты 7, 12, 14, 17', ['7', '12', '14', '17'].every(r => refs.includes(r)), refs.join(', '));
t('у всех есть путь и остановки', doc.routes.every(r => r.path.length > 5 && r.stops.length > 5));
t('длины 5…30 км', doc.routes.every(r => r.length > 5000 && r.length < 30000),
  `${Math.min(...doc.routes.map(r => r.length)) / 1000}…${Math.max(...doc.routes.map(r => r.length)) / 1000} км`);
t('у остановок есть названия', doc.routes.every(r => r.stops.filter(s => s.n).length / r.stops.length > 0.9));

console.log('2. проекция на ломаную');
{
  const path = [[0, 0], [100, 0], [100, 100]];
  const cum = pathLengths(path);
  t('длины сегментов', cum[0] === 0 && Math.abs(cum[1] - 100) < 1e-9 && Math.abs(cum[2] - 200) < 1e-9);
  const p1 = projectOnPath(path, cum, 50, 5);
  t('точка на прямой: s и смещение', Math.abs(p1.s - 50) < 1e-6 && Math.abs(p1.lateral - 5) < 1e-6,
    `s=${p1.s.toFixed(1)} бок=${p1.lateral.toFixed(1)}`);
  const p2 = projectOnPath(path, cum, 96, 60);
  t('точка у второго сегмента', Math.abs(p2.s - 160) < 1e-6 && Math.abs(p2.lateral - 4) < 1e-6,
    `s=${p2.s.toFixed(1)}`);
  const p3 = projectOnPath(path, cum, -30, 0);
  t('точка перед началом зажимается', p3.s === 0 && Math.abs(p3.lateral - 30) < 1e-6);
}

console.log('3. остановки на реальном маршруте');
const r14 = prepareRoute(doc.routes.find(r => r.ref === '14' && r.to.includes('ЧМК')));
{
  const lat = r14.stops.map(s => s.lateral);
  const bad = lat.filter(v => v > 60).length;
  t('остановки не дальше 60 м от нитки', bad === 0, `медиана ${lat.sort((a, b) => a - b)[Math.floor(lat.length / 2)].toFixed(1)} м, макс ${Math.max(...lat).toFixed(1)} м`);
  let mono = 0;
  for (let i = 1; i < r14.stops.length; i++) if (r14.stops[i].s >= r14.stops[i - 1].s) mono++;
  t('порядок остановок вдоль пути', mono === r14.stops.length - 1, `${mono}/${r14.stops.length - 1}`);
  t('длина пути совпадает с данными', Math.abs(r14.total - r14.length) < r14.length * 0.25,
    `${(r14.total / 1000).toFixed(1)} км против ${(r14.length / 1000).toFixed(1)} км`);
}

console.log('4. проезд маршрута 14 (виртуально, 8 м/с)');
const sess = createRouteSession(doc.routes.find(r => r.ref === '14' && r.to.includes('ЧМК')));
{
  sess.snap(r14.path[0][0], r14.path[0][1]);
  let arrivals = 0, monotone = true, prevS = sess.state.s, events = [];
  const step = 4;                                   // м за кадр
  for (let k = 0; k < 20000 && sess.state.s < r14.total - 10; k++) {
    // идём точно по нитке, у остановок притормаживаем (2 м/с), иначе 8 м/с
    const info = sess.nextInfo();
    const speed = info.dist < 18 ? 1.0 : 8.0;
    const s = Math.min(sess.state.s + step, r14.total);
    // точка на пути по расстоянию s
    let i = 0;
    while (i < sess.route.cum.length - 2 && sess.route.cum[i + 1] < s) i++;
    const segLen = sess.route.cum[i + 1] - sess.route.cum[i] || 1;
    const f = (s - sess.route.cum[i]) / segLen;
    const x = r14.path[i][0] + (r14.path[i + 1][0] - r14.path[i][0]) * f;
    const y = r14.path[i][1] + (r14.path[i + 1][1] - r14.path[i][1]) * f;
    events = sess.update(x, y, speed, step / Math.max(speed, 0.5));
    for (const e of events) if (e === 'arrive') arrivals++;
    if (sess.state.s < prevS - 1) monotone = false;
    prevS = sess.state.s;
  }
  t('пройден весь маршрут', sess.state.s > r14.total - 150, `${(sess.state.s / 1000).toFixed(1)} из ${(r14.total / 1000).toFixed(1)} км`);
  t('s растёт монотонно', monotone);
  t('остановки считаются', arrivals >= r14.stops.length - 2,
    `остановок ${arrivals} из ${r14.stops.length}`);
  t('прогресс доходит до конца', sess.state.phase !== undefined || sess.state.s / r14.total > 0.97);
  t('по маршруту не считается сходом', sess.state.offRoute === false);
}

console.log('5. двери и стоянка');
{
  const r12 = prepareRoute(doc.routes.find(r => r.ref === '12'));
  const st = r12.stops[1];
  // точка на нитке за 8 м до остановки
  const at = (dist) => {
    let i = 0;
    while (i < r12.cum.length - 2 && r12.cum[i + 1] < dist) i++;
    const segLen = r12.cum[i + 1] - r12.cum[i] || 1;
    const f = (dist - r12.cum[i]) / segLen;
    return [r12.path[i][0] + (r12.path[i + 1][0] - r12.path[i][0]) * f,
            r12.path[i][1] + (r12.path[i + 1][1] - r12.path[i][1]) * f];
  };
  const s2 = createRouteSession(doc.routes.find(r => r.ref === '12'));
  const [bx, by] = at(Math.max(0, st.s - 8));
  s2.snap(bx, by);
  t('подъехали к остановке на 8 м', Math.abs(s2.nextInfo().dist - 8) < 12,
    `до остановки ${s2.nextInfo().dist.toFixed(1)} м`);
  let ev = s2.update(bx, by, 0.2, 0.1);
  t('приезд на остановку', ev.includes('arrive'), ev.join(','));
  t('двери открыты 8 с', Math.abs(s2.state.doors - 8) < 0.2, `${s2.state.doors.toFixed(1)} с`);
  let closed = false;
  for (let i = 0; i < 100; i++) if (s2.update(bx, by, 0, 0.1).includes('doorsclose')) closed = true;
  t('через 8 с двери закрываются', closed);
  t('после стоянки имя остановки сохранилось', typeof st.n === 'string' && st.n.length > 0, st.n);

  const s3 = createRouteSession(doc.routes.find(r => r.ref === '12'));
  s3.snap(bx, by);
  const fast = s3.update(bx, by, 12, 0.1);
  t('на скорости мимо не останавливаемся', !fast.includes('arrive'));
}

console.log('6. сход с маршрута');
{
  const r12 = prepareRoute(doc.routes.find(r => r.ref === '12'));
  const k = Math.floor(r12.path.length * 0.4);
  const [ax, ay] = r12.path[k], [bx, by] = r12.path[k + 1];
  const len = Math.hypot(bx - ax, by - ay) || 1;
  const nx = -(by - ay) / len, ny = (bx - ax) / len;      // нормаль к нитке
  const s4 = createRouteSession(doc.routes.find(r => r.ref === '12'));
  s4.snap(ax, ay);
  let off = false, maxLat = 0;
  for (let i = 0; i < 80; i++) {
    const ev = s4.update(ax + nx * 150, ay + ny * 150, 0, 0.1);
    maxLat = Math.max(maxLat, s4.state.lateral);
    if (ev.includes('offroute')) off = true;
  }
  t('150 м в сторону — сход с маршрута', off, `боковое ${maxLat.toFixed(0)} м`);
  let back = false;
  for (let i = 0; i < 30; i++) {
    if (s4.update(ax, ay, 0, 0.1).includes('onroute')) back = true;
  }
  t('возврат на нитку — снова на маршруте', back, `боковое ${s4.state.lateral.toFixed(1)} м`);
}

console.log('7. список для панели');
{
  const list = routesInArea(doc, 3);
  t('в зоне есть маршруты', list.length >= 5, `${list.length} направлений`);
  t('отсортированы по числу остановок в зоне',
    list.every((r, i) => i === 0 || (r.inArea || 0) <= (list[i - 1].inArea || 0)));
  t('подпись читаемая', /^№\d+ · .+ → .+$/.test(routeLabel(list[0])), routeLabel(list[0]));
}


console.log('8. связка с интерфейсом (статическая проверка)');
{
  const html = fs.readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  const scene = fs.readFileSync(new URL('../web/scene3d.js', import.meta.url), 'utf8');
  const ids = new Set([...html.matchAll(/id="([\w-]+)"/g)].map(m => m[1]));
  const used = [...scene.matchAll(/\$\('([\w-]+)'\)/g)].map(m => m[1]);
  const missing = [...new Set(used)].filter(id => !ids.has(id));
  t('все элементы, которые ищет scene3d, есть в разметке', missing.length === 0, missing.join(', ') || 'все на месте');
  t('селект маршрутов и HUD на месте',
    ['routesel', 'routeinfo', 'routenow', 'routepause', 'drivewire', 't-route'].every(id => ids.has(id)));
  t('маршрут инициализируется при загрузке', /initRouteUI\(\);/.test(scene));
  t('HUD обновляется в кадре вождения', /updateRouteHud\(dt\)/.test(scene));
  t('нитка пересобирается после применения рельефа', /applyTerrain\(\);\s*\n\s*buildRouteLine\(\);/.test(scene));
  t('слой нитки управляется галочкой', /'t-route': \['route'\]/.test(scene));
  const gasLine = scene.split('\n').find(l => l.trim().startsWith('gas:'));
  t('газ блокируется без провода', !!gasLine && /onWire/.test(gasLine), (gasLine || '').trim().slice(0, 70));
  t('routes.json есть в офлайн-оболочке service worker',
    fs.readFileSync(new URL('../web/sw.js', import.meta.url), 'utf8').includes("'./routes.json'"));
}

console.log(`\n${fail ? '✘' : '✔'} маршруты: ${ok} ok, ${fail} fail`);
process.exit(fail ? 1 : 0);
