/* 2D-режим: та же карта, отрисованная Canvas 2D — работает без WebGL. */

const $ = id => document.getElementById(id);
const D2R = Math.PI / 180;

const LAND_COL = {
  residential: '#ded6c6', industrial: '#d2cbc8', commercial: '#e2d8c6', railway: '#d6cfca',
  construction: '#d9d2c6', quarry: '#cbc3ba', farmland: '#e2e2c9', public: '#e6e0d4',
  grass: '#d3e2bf', parking: '#d8d4cb', water: '#8fc0da',
};
const GREEN_COL = {
  forest: '#a9c795', park: '#b4d29f', grass: '#c4daa3', scrub: '#bacf9e',
  pitch: '#a2cc9c', playground: '#c9d8ad', cemetery: '#c2cdab', allotments: '#ccd9b1',
  sand: '#e7e0c1',
};
const BLD_COL = {
  residential: '#d9c5a6', house: '#e6cfa8', commercial: '#cdb491', public: '#cbb69c',
  industrial: '#b6aea8', utility: '#c4beb4', other: '#d5c2a7',
};
const ROAD_STYLE = {
  path: ['#e9e2d3', 1], minor: ['#fbf8f1', 1], secondary: ['#e8e3d6', 1],
  primary: ['#f3d68f', 1], trunk: ['#f6c86a', 1],
};
const ROAD_BUCKET = c => {
  if (['motorway', 'trunk'].includes(c)) return 'trunk';
  if (['primary', 'primary_link'].includes(c)) return 'primary';
  if (['secondary', 'secondary_link', 'tertiary'].includes(c)) return 'secondary';
  if (['footway', 'path', 'steps', 'cycleway', 'pedestrian'].includes(c)) return 'path';
  return 'minor';
};

const cv = document.createElement('canvas');
cv.style.display = 'block';
$('app').appendChild(cv);
const ctx = cv.getContext('2d');

let DPR = Math.min(devicePixelRatio || 1, 2);
let W = 0, H = 0;

let map = null, meta = null;
let view = { x: 0, y: 0, s: 0.35 };      // центр в метрах данных, масштаб px/м
let viewGoal = { ...view };
let dirty = true, needFit = true;
let show = { buildings: 1, roads: 1, water: 1, green: 1, labels: 1 };
let heightK = 1.0;

const paths = { landuse: {}, green: {}, water: null, rail: null, roads: {}, bld: {} };

/* ------------------------------------------------------------ геометрия */

function polyPath(items, closeHoles) {
  const p = new Path2D();
  for (const it of items) {
    const ring = it.p || (it.poly && it.poly.p);
    if (!ring || ring.length < 4) continue;
    p.moveTo(ring[0][0], ring[0][1]);
    for (let i = 1; i < ring.length; i++) p.lineTo(ring[i][0], ring[i][1]);
    p.closePath();
    const holes = it.holes || (it.poly && it.poly.holes);
    if (closeHoles && holes) {
      for (const h of holes) {
        if (h.length < 4) continue;
        p.moveTo(h[0][0], h[0][1]);
        for (let i = 1; i < h.length; i++) p.lineTo(h[i][0], h[i][1]);
        p.closePath();
      }
    }
  }
  return p;
}

function linePath(items) {
  const p = new Path2D();
  for (const it of items) {
    const pts = it.p;
    if (!pts || pts.length < 2) continue;
    p.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) p.lineTo(pts[i][0], pts[i][1]);
  }
  return p;
}

function prepare() {
  const by = (arr, key) => {
    const o = {};
    for (const it of arr) (o[it[key]] = o[it[key]] || []).push(it);
    return o;
  };
  for (const [k, items] of Object.entries(by(map.landuse, 'k'))) paths.landuse[k] = polyPath(items, true);
  for (const [k, items] of Object.entries(by(map.green, 'k'))) paths.green[k] = polyPath(items, true);
  paths.water = polyPath(map.water.concat(map.waterlines.map(w => ({ p: w.p }))), true);
  paths.rail = linePath(map.rail);
  const rb = {};
  for (const r of map.roads) (rb[ROAD_BUCKET(r.c)] = rb[ROAD_BUCKET(r.c)] || []).push(r);
  for (const [k, items] of Object.entries(rb)) {
    paths.roads[k] = { path: linePath(items), widths: items };
  }
  for (const [k, items] of Object.entries(by(map.buildings, 'k'))) paths.bld[k] = polyPath(items, true);
}

/* ------------------------------------------------------------ отрисовка */

function resize() {
  W = innerWidth; H = innerHeight;
  DPR = Math.min(devicePixelRatio || 1, 2);
  cv.width = Math.round(W * DPR);
  cv.height = Math.round(H * DPR);
  cv.style.width = W + 'px';
  cv.style.height = H + 'px';
  if (needFit) fit();
  dirty = true;
}

function fit() {
  const [ex, ey] = meta.extent;
  viewGoal.s = Math.min(W / ex, H / ey) * 0.92;
  viewGoal.x = meta.center[0]; viewGoal.y = meta.center[1];
  view.s = viewGoal.s; view.x = viewGoal.x; view.y = viewGoal.y;
  needFit = false;
}

function applyTransform() {
  ctx.setTransform(DPR * view.s, 0, 0, -DPR * view.s,
    DPR * (W / 2 - view.x * view.s), DPR * (H / 2 + view.y * view.s));
}

function draw() {
  const s = view.s;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#eef1f4';
  ctx.fillRect(0, 0, cv.width, cv.height);

  applyTransform();

  // подложка участка
  const [ex, ey] = meta.extent, [cx, cy] = meta.center;
  ctx.fillStyle = '#e3dccd';
  ctx.fillRect(cx - ex / 2, cy - ey / 2, ex, ey);

  // landuse
  for (const [k, p] of Object.entries(paths.landuse)) {
    ctx.fillStyle = LAND_COL[k] || '#ddd8cf';
    ctx.fill(p, 'evenodd');
  }
  // зелень
  if (show.green) {
    for (const [k, p] of Object.entries(paths.green)) {
      ctx.fillStyle = GREEN_COL[k] || '#c2d8a8';
      ctx.fill(p, 'evenodd');
    }
  }
  // вода
  if (show.water && paths.water) {
    ctx.fillStyle = '#8fc0da';
    ctx.fill(paths.water, 'evenodd');
    ctx.strokeStyle = '#7fb4d1';
    ctx.lineWidth = 1 / s;
    ctx.stroke(paths.water);
  }
  // дороги
  if (show.roads) {
    const order = ['path', 'minor', 'secondary', 'primary', 'trunk'];
    for (const key of order) {
      const bucket = paths.roads[key];
      if (!bucket) continue;
      const [col] = ROAD_STYLE[key];
      // обводка (бордюр)
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = key === 'path' ? '#ded7c8' : '#c9c0b1';
      ctx.lineWidth = (key === 'trunk' ? 22 : key === 'primary' ? 18 : key === 'secondary' ? 14 : 9) / s * 0 + 9;
      ctx.save();
      ctx.setLineDash([]);
      const widths = bucket.widths;
      ctx.beginPath();
      // рисуем индивидуально, чтобы учесть ширину
      for (const r of widths) {
        const pts = r.p;
        ctx.lineWidth = (r.w + 2.4);
        ctx.beginPath();
        ctx.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
        ctx.strokeStyle = '#cdc4b4';
        ctx.stroke();
      }
      for (const r of widths) {
        const pts = r.p;
        ctx.beginPath();
        ctx.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
        ctx.strokeStyle = col;
        ctx.lineWidth = Math.max(0.8, r.w);
        ctx.stroke();
      }
      ctx.restore();
    }
  }
  // ж/д
  if (paths.rail) {
    ctx.strokeStyle = '#8d8b86';
    ctx.lineWidth = 3.2;
    ctx.setLineDash([9, 5]);
    ctx.stroke(paths.rail);
    ctx.setLineDash([]);
  }
  // здания с тенью
  if (show.buildings) {
    const dx = 0.55 * heightK, dy = -0.75 * heightK;   // смещение тени в метрах
    for (const [k, p] of Object.entries(paths.bld)) {
      ctx.save();
      ctx.translate(dx, dy);
      ctx.fillStyle = 'rgba(90,80,66,.20)';
      ctx.fill(p, 'evenodd');
      ctx.restore();
      ctx.fillStyle = BLD_COL[k] || '#cdb9a0';
      ctx.fill(p, 'evenodd');
      ctx.strokeStyle = 'rgba(120,104,84,.55)';
      ctx.lineWidth = 0.7 / s;
      ctx.stroke(p);
    }
  }
  // подписи улиц
  if (show.labels && s > 0.22) drawLabels();

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  drawScale(s);
  dirty = false;
}

function drawLabels() {
  ctx.save();
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  const seen = new Set();
  const rank = { motorway: 0, trunk: 1, primary: 2, secondary: 3, tertiary: 4 };
  const list = map.roads.filter(r => r.n && r.n in { } === false && r.c in rank)
    .sort((a, b) => rank[a.c] - rank[b.c]);
  ctx.font = '600 12px -apple-system, "Segoe UI", Roboto, Arial';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const r of list) {
    if (seen.has(r.n) || seen.size > 120) continue;
    let best = 0, bl = 0;
    for (let i = 0; i < r.p.length - 1; i++) {
      const l = Math.hypot(r.p[i + 1][0] - r.p[i][0], r.p[i + 1][1] - r.p[i][1]);
      if (l > bl) { bl = l; best = i; }
    }
    if (bl < 90 / view.s) continue;
    seen.add(r.n);
    const mx = (r.p[best][0] + r.p[best + 1][0]) / 2;
    const my = (r.p[best][1] + r.p[best + 1][1]) / 2;
    const sx = (mx - view.x) * view.s + W / 2;
    const sy = H / 2 - (my - view.y) * view.s;
    if (sx < 60 || sx > W - 60 || sy < 30 || sy > H - 30) continue;
    const ang = Math.atan2(-(r.p[best + 1][1] - r.p[best][1]), r.p[best + 1][0] - r.p[best][0]);
    ctx.save();
    ctx.translate(sx, sy);
    ctx.rotate(Math.abs(ang) > Math.PI / 2 ? ang + Math.PI : ang);
    const tw = ctx.measureText(r.n).width;
    ctx.fillStyle = 'rgba(20,26,34,.58)';
    ctx.beginPath();
    const pad = 5, h = 16, rr = 4;
    ctx.roundRect(-tw / 2 - pad, -h / 2, tw + pad * 2, h, rr);
    ctx.fill();
    ctx.fillStyle = '#eef3f8';
    ctx.fillText(r.n, 0, 1);
    ctx.restore();
  }
  ctx.restore();
}

function drawScale(s) {
  const mPerPx = 1 / s;
  const px = 90;
  const raw = mPerPx * px;
  const nice = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000].reduce(
    (a, b) => Math.abs(b - raw) < Math.abs(a - raw) ? b : a);
  $('scaletxt').textContent = nice >= 1000 ? (nice / 1000) + ' км' : nice + ' м';
  $('scalbar').style.width = Math.round(nice / mPerPx) + 'px';
}

/* ------------------------------------------------------------ интерактив */

function loop() {
  const k = 0.22;
  view.x += (viewGoal.x - view.x) * k;
  view.y += (viewGoal.y - view.y) * k;
  view.s += (viewGoal.s - view.s) * k;
  if (Math.abs(viewGoal.s - view.s) > 1e-5 || Math.abs(viewGoal.x - view.x) > 0.05 ||
      Math.abs(viewGoal.y - view.y) > 0.05) dirty = true;
  if (dirty) draw();
  requestAnimationFrame(loop);
}

let drag = null;
cv.addEventListener('pointerdown', e => {
  drag = { x: e.clientX, y: e.clientY, vx: viewGoal.x, vy: viewGoal.y };
  cv.setPointerCapture(e.pointerId);
  cv.style.cursor = 'grabbing';
});
cv.addEventListener('pointerup', () => { drag = null; cv.style.cursor = 'grab'; });
cv.addEventListener('pointermove', e => {
  if (!drag) return;
  viewGoal.x = drag.vx - (e.clientX - drag.x) / view.s;
  viewGoal.y = drag.vy + (e.clientY - drag.y) / view.s;
});
cv.addEventListener('wheel', e => {
  e.preventDefault();
  const f = Math.exp(-e.deltaY * 0.0015);
  const mx = (e.clientX - W / 2) / view.s + view.x;
  const my = -(e.clientY - H / 2) / view.s + view.y;
  const ns = Math.max(0.02, Math.min(6, viewGoal.s * f));
  const r = ns / viewGoal.s;
  viewGoal.x = mx + (viewGoal.x - mx) * r;
  viewGoal.y = my + (viewGoal.y - my) * r;
  viewGoal.s = ns;
}, { passive: false });

const keys = new Set();
addEventListener('keydown', e => { keys.add(e.code); });
addEventListener('keyup', e => keys.delete(e.code));
setInterval(() => {
  if (!keys.size) return;
  const step = 90 / viewGoal.s;
  if (keys.has('KeyW') || keys.has('ArrowUp')) viewGoal.y += step;
  if (keys.has('KeyS') || keys.has('ArrowDown')) viewGoal.y -= step;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) viewGoal.x -= step;
  if (keys.has('KeyD') || keys.has('ArrowRight')) viewGoal.x += step;
}, 16);

/* ------------------------------------------------------------ загрузка */

async function getJSON(url) {
  try {
    const r = await fetch(url, { cache: 'no-cache' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } catch (e) {
    return await new Promise((res, rej) => {
      const x = new XMLHttpRequest();
      x.open('GET', url + '?t=' + Date.now());
      x.onload = () => { try { res(JSON.parse(x.responseText)); } catch (err) { rej(err); } };
      x.onerror = () => rej(new Error('не удалось загрузить ' + url));
      x.send();
    });
  }
}

(async function start() {
  try {
    $('lmsg').textContent = 'загружаю геометрию…';
    map = await getJSON('./map.json');
    meta = map.meta;
    $('lbar').style.width = '60%';
    $('lmsg').textContent = 'рисую план…';
    prepare();
    resize();
    addEventListener('resize', resize);

    $('title').textContent = meta.title || meta.name;
    $('subtitle').innerHTML = `${meta.counts.buildings.toLocaleString('ru-RU')} зданий · ` +
      `${(meta.extent[0] / 1000).toFixed(2)}×${(meta.extent[1] / 1000).toFixed(2)} км · ` +
      `<span class="tag">OSM · 2D</span>`;
    $('area').textContent = `${(meta.extent[0] * meta.extent[1] / 1e6).toFixed(1)} км²`;
    $('fps').textContent = '2D';
    $('tris').textContent = '—';

    $('v-top').onclick = () => { document.querySelectorAll('.seg button').forEach(b => b.classList.remove('on')); $('v-top').classList.add('on'); fit(); dirty = true; };
    $('v-iso').onclick = () => { document.querySelectorAll('.seg button').forEach(b => b.classList.remove('on')); $('v-iso').classList.add('on'); viewGoal.s = Math.min(W / meta.extent[0], H / meta.extent[1]) * 1.9; };
    $('v-street').onclick = () => { document.querySelectorAll('.seg button').forEach(b => b.classList.remove('on')); $('v-street').classList.add('on'); viewGoal.s = 1.1; };

    $('t-b').onchange = e => { show.buildings = e.target.checked; dirty = true; };
    $('t-r').onchange = e => { show.roads = e.target.checked; dirty = true; };
    $('t-w').onchange = e => { show.water = e.target.checked; dirty = true; };
    $('t-g').onchange = e => { show.green = e.target.checked; dirty = true; };
    $('t-t').onchange = e => { dirty = true; };
    $('t-l').onchange = e => { show.labels = e.target.checked; dirty = true; };
    $('t-s').onchange = e => { heightK = e.target.checked ? 1 : 0; dirty = true; };
    $('hscale').oninput = e => { heightK = e.target.value / 100; $('hsv').textContent = (e.target.value / 100).toFixed(2); dirty = true; };

    $('engine').textContent = 'Движок: 2D';
    $('engine').onclick = () => { location.search = '?engine=3d'; };
    $('t-t').parentElement.parentElement.style.opacity = .45;   // деревья только в 3D
    $('hint').innerHTML = '<span>мышь</span> — панорама · <span>колесо</span> — зум · ' +
      '<span>WASD</span> — движение · 2D-режим (WebGL недоступен)';

    draw();
    window.__bootOK = true;
    $('lbar').style.width = '100%';
    $('loading').style.opacity = 0;
    setTimeout(() => $('loading').remove(), 500);
    requestAnimationFrame(loop);
  } catch (e) {
    console.error(e);
    window.__fail && window.__fail('Ошибка загрузки данных: ' + (e.message || e));
  }
})();
