/* Смоук-тест осадков (web/precip.js) без WebGL: проверяем сборку систем,
   переключение типа, расчёт размера точки, гашение на высоте и уборку.
   Шейдеры тут не компилируются — их проверяет браузер, — но вся JS-обвязка
   и все uniform-пути проходятся по-настоящему.

   Запуск: node scripts/test_precip.mjs
*/
// ---------------------------------------------------------------- заглушки
class V3 {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
}
class V2 { constructor(x = 0, y = 0) { this.x = x; this.y = y; } set(x, y) { this.x = x; this.y = y; return this; } }
class Col { constructor(c) { this.c = c; } set(c) { this.c = c; return this; } }
class Attr { constructor(a, n) { this.array = a; this.itemSize = n; } }
class Geo {
  constructor() { this.attributes = {}; this.boundingSphere = null; }
  setAttribute(k, v) { this.attributes[k] = v; return this; }
  dispose() { this.disposed = true; }
}
class Mat {
  constructor(p = {}) { Object.assign(this, p); this.uniforms = p.uniforms || {}; }
  dispose() { this.disposed = true; }
}
class Points {
  constructor(g, m) { this.geometry = g; this.material = m; this.visible = false; this.position = new V3(); }
}
class Tex { constructor(c) { this.image = c; this.disposed = false; } dispose() { this.disposed = true; } }

const THREE = {
  Vector2: V2, Vector3: V3, Color: Col, Sphere: class { constructor(c, r) { this.center = c; this.radius = r; } },
  BufferAttribute: Attr, InstancedBufferAttribute: Attr, BufferGeometry: Geo,
  ShaderMaterial: Mat, Points, CanvasTexture: Tex,
  SRGBColorSpace: 'srgb', LinearFilter: 1, NormalBlending: 2,
};

// canvas-заглушка (спрайты рисуются процедурно)
const ctxStub = {
  createRadialGradient: () => ({ addColorStop() {} }),
  createLinearGradient: () => ({ addColorStop() {} }),
  fillRect() {}, clearRect() {}, fillText() {}, drawImage() {},
  set fillStyle(v) {}, set font(v) {}, set filter(v) {},
  set textAlign(v) {}, set textBaseline(v) {}, set letterSpacing(v) {},
};
globalThis.document = {
  createElement: () => ({ width: 0, height: 0, getContext: () => ctxStub }),
};

const { createPrecipitation } = await import('../web/precip.js');

let fail = 0;
const check = (name, ok, info) => {
  console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${info ? '  — ' + info : ''}`);
  if (!ok) fail++;
};

const scene = { added: [], removed: [], add(o) { this.added.push(o); }, remove(o) { this.removed.push(o); } };
const P = createPrecipitation(THREE);
P.attach(scene);

check('в сцену добавлены обе системы', scene.added.length === 2,
  scene.added.map(o => o.name).join(', '));

const rain = P.systems.rain, snow = P.systems.snow;
check('частиц в дожде 13 000', rain.pts.geometry.attributes.position.array.length === 13000 * 3);
check('частиц в снеге 11 000', snow.pts.geometry.attributes.position.array.length === 11000 * 3);
check('у частиц есть скорость, размер и зерно',
  !!snow.pts.geometry.attributes.aSpeed && !!snow.pts.geometry.attributes.aSize && !!snow.pts.geometry.attributes.aSeed);

P.set('rain');
check('дождь включается, снег гаснет', rain.pts.visible === true && snow.pts.visible === false);
P.set('snow');
check('снег включается, дождь гаснет', snow.pts.visible === true && rain.pts.visible === false);

// объём вокруг камеры: высота 10 и 300 м
const cam = { position: new V3(500, 10, -700), fov: 55 };
const rend = { getSize: () => new V2(1440, 860), getPixelRatio: () => 2 };
P.update(cam, 0.016, rend);
const u = snow.uniforms;
check('время идёт', u.uTime.value > 0, `${u.uTime.value.toFixed(3)} с`);
check('центр объёма совпадает с камерой',
  Math.abs(u.uCam.value.x - 500) < 1e-6 && Math.abs(u.uCam.value.y - 10) < 1e-6);
check('размер точки пересчитан в пиксели', u.uPx.value > 100, `${u.uPx.value.toFixed(0)} px/рад`);
const opLow = u.uOpacity.value;
check('осадки видны на земле', opLow > 0.5, opLow.toFixed(2));

const w0 = u.uWind.value.x;
for (let i = 0; i < 400; i++) P.update(cam, 1 / 60, rend);
check('ветер гуляет по времени', Math.abs(u.uWind.value.x - w0) > 0.01,
  `${w0.toFixed(2)} → ${u.uWind.value.x.toFixed(2)}`);

cam.position.y = 300;
P.update(cam, 0.016, rend);
check('с высоты осадки гаснут', u.uOpacity.value < opLow * 0.2,
  `${u.uOpacity.value.toFixed(2)} против ${opLow.toFixed(2)}`);

P.set('none');
check('выключение гасит обе системы', !rain.pts.visible && !snow.pts.visible);

P.dispose();
check('dispose убирает системы из сцены', scene.removed.length === 2);

console.log(fail ? `\n${fail} fail` : '\nвсё в порядке');
process.exit(fail ? 1 : 0);
