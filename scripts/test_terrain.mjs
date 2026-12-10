/* Тест рельефа: web/terrain.json + web/terrain.js
 *
 * Проверяем не «красоту», а корректность данных и интерполяции:
 *  1) сетка целая, размеры и шаг совпадают с массивом;
 *  2) высоты лежат в правдоподобном для Челябинска диапазоне;
 *  3) в узлах сетки интерполяция возвращает ровно значение из файла;
 *  4) между узлами — линейно (билинейно), без разрывов и выбросов;
 *  5) уклон в центре города и на склоне бора отличается в разумных пределах;
 *  6) displaceGeometry действительно поднимает вершины по высоте;
 *  7) за границами сетки высота «зажимается», а не улетает в NaN.
 */
import fs from 'node:fs';
import * as THREE from '../web/vendor/three.module.js';
import { createTerrain, displaceGeometry, applyTerrainToScene } from '../web/terrain.js';

let ok = 0, fail = 0;
const t = (name, cond, extra = '') => {
  if (cond) { ok++; console.log('  ✔', name, extra); }
  else { fail++; console.log('  ✘', name, extra); }
};

const doc = JSON.parse(fs.readFileSync(new URL('../web/terrain.json', import.meta.url)));
const T = createTerrain(doc);

console.log('1. структура сетки');
t('nx×ny = длина массива', doc.data.length === doc.nx * doc.ny, `${doc.nx}×${doc.ny}=${doc.nx * doc.ny}`);
t('шаг 30 м', Math.abs(doc.step - 30) < 0.001, doc.step + ' м');
t('origin в метрах карты', Math.abs(doc.origin[0]) > 1000 && Math.abs(doc.origin[1]) > 1000, doc.origin.join(', '));

console.log('2. диапазон высот');
t('все значения — конечные числа', doc.data.every(v => Number.isFinite(v)));
t('minH/maxH совпадают с данными',
  (() => { let mn = Infinity, mx = -Infinity;
    for (const v of doc.data) { if (v < mn) mn = v; if (v > mx) mx = v; }
    return Math.abs(doc.minH - mn) < 0.2 && Math.abs(doc.maxH - mx) < 0.2; })(),
    '',
  `${doc.minH}…${doc.maxH} м`);
t('перепад 30…120 м (Челябинск: бор + пойма Миасса)', doc.maxH - doc.minH > 30 && doc.maxH - doc.minH < 120,
  (doc.maxH - doc.minH).toFixed(0) + ' м');
t('база — абсолютная высота 190…260 м', doc.base > 190 && doc.base < 260, doc.base + ' м абс.');

console.log('3. интерполяция в узлах');
let maxErr = 0, checked = 0;
for (let j = 0; j < doc.ny; j += 7) {
  for (let i = 0; i < doc.nx; i += 7) {
    const x = doc.origin[0] + i * doc.step, y = doc.origin[1] + j * doc.step;
    maxErr = Math.max(maxErr, Math.abs(T.height(x, y) - doc.data[j * doc.nx + i]));
    checked++;
  }
}
t('в узлах высота = значение из файла', maxErr < 0.01, `${checked} точек, ошибка ${maxErr.toExponential(1)}`);

console.log('4. гладкость и отсутствие выбросов');
let maxStep = 0, prev = T.height(doc.origin[0], 0);
for (let x = doc.origin[0] + 5; x < doc.origin[0] + doc.nx * doc.step; x += 5) {
  const h = T.height(x, 0);
  maxStep = Math.max(maxStep, Math.abs(h - prev));
  prev = h;
}
t('по линии 5-метровыми шагами нет скачков > 2 м', maxStep < 2, `макс шаг ${maxStep.toFixed(2)} м`);
t('heightWorld совпадает с height (мир z = -y)', Math.abs(T.heightWorld(120, -340) - T.height(120, 340)) < 1e-9);

console.log('5. уклоны');
const sCenter = T.slope(0, 0);
let sMax = 0, sMaxAt = [0, 0];
for (let j = 0; j < doc.ny; j += 4) {
  for (let i = 0; i < doc.nx; i += 4) {
    const x = doc.origin[0] + i * doc.step, y = doc.origin[1] + j * doc.step;
    const s = T.slope(x, y);
    if (s > sMax) { sMax = s; sMaxAt = [x, y]; }
  }
}
t('уклон в центре < 8 %', sCenter < 8, sCenter.toFixed(1) + ' %');
t('самый крутой склон 2…40 %', sMax > 2 && sMax < 40,
  `${sMax.toFixed(1)} % в (${sMaxAt[0].toFixed(0)}, ${sMaxAt[1].toFixed(0)})`);

console.log('6. перенос вершин');
const geo = {
  attributes: { position: {
    count: 3, array: new Float32Array([0, 0.5, 0, 200, 0.5, -200, -1500, 0.5, 900]),
    getX(i) { return this.array[i * 3]; },
    getY(i) { return this.array[i * 3 + 1]; },
    getZ(i) { return this.array[i * 3 + 2]; },
    setY(i, v) { this.array[i * 3 + 1] = v; },
    needsUpdate: false,
  } },
  computeBoundingSphere() {}, computeBoundingBox() {},
};
const moved = displaceGeometry(geo, T.heightWorld, null);
const a = geo.attributes.position.array;
t('вершины сдвинуты по высоте', moved === 3 && Math.abs(a[1] - (0.5 + T.heightWorld(0, 0))) < 1e-4,
  `${moved} вершин, Δy=${(a[1] - 0.5).toFixed(1)} м`);
t('сдвиг разный в разных точках', Math.abs(a[1] - a[4]) > 0.2 && Math.abs(a[4] - a[7]) > 0.2,
  `три вершины: ${(a[1] - 0.5).toFixed(1)} / ${(a[4] - 0.5).toFixed(1)} / ${(a[7] - 0.5).toFixed(1)} м`);

console.log('7. края сетки');
const far = T.height(1e6, 1e6);
const near = T.height(-1e6, -1e6);
t('за границей — конечное число (зажим)', Number.isFinite(far) && Number.isFinite(near), `${near.toFixed(0)} / ${far.toFixed(0)} м`);
t('за границей не NaN и в диапазоне сетки', far >= doc.minH - 0.1 && near <= doc.maxH + 0.1);

console.log('8. перенос сцены (тот же код, что в браузере)');
{
  const scene = new THREE.Scene();

  // крупный слитый меш: дорога поперёк карты, вершины в мировых координатах
  const big = new THREE.BufferGeometry();
  big.setAttribute('position', new THREE.Float32BufferAttribute(
    [-3000, 0.54, 0, 3000, 0.54, 0, 3000, 0.54, -3000, -3000, 0.54, -3000], 3));
  const bigMesh = new THREE.Mesh(big, new THREE.MeshBasicMaterial());
  scene.add(bigMesh);

  // мелкий объект: павильон в ЮЗ-углу (своя трансформация)
  const small = new THREE.Mesh(new THREE.BoxGeometry(4, 3, 3), new THREE.MeshBasicMaterial());
  small.position.set(-2500, 0, 1800);
  scene.add(small);

  // экземпляры: три дерева
  const inst = new THREE.InstancedMesh(new THREE.ConeGeometry(2, 8, 6), new THREE.MeshBasicMaterial(), 3);
  const o3 = new THREE.Object3D();
  [[-2000, 0, 1000], [0, 0, 0], [1500, 0, -1200]].forEach((pos, i) => {
    o3.position.set(pos[0], 0, pos[2]); o3.updateMatrix(); inst.setMatrixAt(i, o3.matrix);
  });
  scene.add(inst);

  // объект, который не должен двигаться
  const noT = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshBasicMaterial());
  noT.position.set(500, 0, 500); noT.userData.noTerrain = true;
  scene.add(noT);

  const st = applyTerrainToScene(scene, T, THREE);
  const a = big.attributes.position.array;
  t('слитый меш: вершины подняты', Math.abs(a[1] - 0.54) > 1 && Math.abs(a[7] - 0.54) > 1,
    `y=${a[1].toFixed(1)} / ${a[7].toFixed(1)}`);
  t('слитый меш: высота разная по карте', Math.abs(a[1] - a[7]) > 1, `Δ=${(a[1] - a[7]).toFixed(1)} м`);
  t('мелкий объект сдвинут целиком по своей точке',
    Math.abs(small.position.y - T.heightWorld(-2500, 1800)) < 1e-3, `y=${small.position.y.toFixed(1)}`);
  const mm = new THREE.Matrix4(), pp = new THREE.Vector3(), qq = new THREE.Quaternion(), ss = new THREE.Vector3();
  let instOk = true, instVals = [];
  for (let i = 0; i < 3; i++) {
    inst.getMatrixAt(i, mm); mm.decompose(pp, qq, ss);
    const want = T.heightWorld(pp.x, pp.z);
    instVals.push(`${pp.y.toFixed(0)}`);
    if (Math.abs(pp.y - want) > 1e-2) instOk = false;
  }
  t('экземпляры подняты по рельефу', instOk, 'y = ' + instVals.join(' / '));
  t('noTerrain пропущен', noT.position.y === 0);
  t('статистика посчитана', st.meshes >= 2 && st.inst === 1 && st.verts >= 4 && st.skipped === 1,
    JSON.stringify(st));
}

console.log('8. плита земли совпадает с поверхностью дорог (трава не вылезает на асфальт)');
{
  /* Дороги, тротуары и разметка раскладываются по height(), а земля — это плита
   * PlaneGeometry с узлами ровно в узлах сетки высот. Если плита нарезана иначе
   * (сдвиг фазы или билинейное сглаживание), в складках рельефа её треугольники
   * уходят выше асфальта — замер на старте маршрута №14 давал +1,19 м травы над
   * дорогой. Тест проверяет, что внутри ячейки плита и height() — одна плоскость. */
  const mat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  const rc = new THREE.Raycaster();
  let worst = 0, probes = 0, cells = 0;
  for (let k = 0; k < 120; k++) {
    const i = 1 + ((k * 37) % (doc.nx - 3)), j = 1 + ((k * 53) % (doc.ny - 3));
    const X0 = doc.origin[0] + i * doc.step, Y0 = doc.origin[1] + j * doc.step;
    const geo = new THREE.PlaneGeometry(doc.step, doc.step, 1, 1);
    geo.rotateX(-Math.PI / 2);
    geo.translate(X0 + doc.step / 2, 0, -(Y0 + doc.step / 2));
    const pos = geo.attributes.position, arr = pos.array;
    for (let q = 0; q < pos.count; q++) arr[q * 3 + 1] = T.heightWorld(arr[q * 3], arr[q * 3 + 2]);
    pos.needsUpdate = true;
    const m = new THREE.Mesh(geo, mat);
    m.updateMatrixWorld(true);
    for (let a = 1; a < 6; a++) {
      for (let b = 1; b < 6; b++) {
        const gx = X0 + doc.step * a / 6, gy = Y0 + doc.step * b / 6;
        const h = T.height(gx, gy);
        rc.set(new THREE.Vector3(gx, h + 200, -gy), new THREE.Vector3(0, -1, 0));
        const hit = rc.intersectObject(m, false)[0];
        if (!hit) continue;
        worst = Math.max(worst, Math.abs(hit.point.y - h));
        probes++;
      }
    }
    cells++;
  }
  t('плита и height() — одна поверхность', worst < 1e-3,
    `${cells} ячеек, ${probes} точек, макс расхождение ${worst.toExponential(1)} м`);

  /* зазор слоёв: земля (landuse) 0,12 → тротуар 0,62 → бордюр 0,86 → дорога 0,78.
     Асфальт должен быть выше травы минимум на плиту+запас */
  const src = fs.readFileSync(new URL('../web/scene3d.js', import.meta.url), 'utf8');
  t('есть кольцо дальнего плана', /function buildFarRing/.test(src) && /buildFarRing\(g, gm/.test(src));
  t('грубой плиты под городом больше нет', !/put\(far, far, 72, 72, 0, 0, -0\.35\)/.test(src));
  t('узлы плиты = узлы сетки высот', /put\(x1 - x0, y1 - y0, TERR\.nx - 1, TERR\.ny - 1/.test(src));
}

console.log(`\n${fail ? '✘' : '✔'} рельеф: ${ok} ok, ${fail} fail`);
process.exit(fail ? 1 : 0);
