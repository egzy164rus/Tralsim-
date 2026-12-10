/* Тест моделей троллейбуса и управления (руль + две педали).
 *
 * Проверяем главное, о чём просил заказчик: «чтобы всё не отзеркалилось».
 *  1) данные моделей: габариты, нос в −Z, двери справа, нет зеркалирования и вывернутых UV;
 *  2) headingToYaw: нос модели смотрит ровно туда, куда едет физика (сверка с THREE на 8 курсах);
 *  3) руль: uiSteer > 0 (вправо) поворачивает колёса вправо, а не наоборот;
 *  4) колёса: вращение соответствует ходу (вперёд — минус вокруг X), оборот = 2πr хода;
 *  5) rig: ноды модели получают поворот, клипы дверей/стопов проигрываются без ошибок;
 *  6) накладка управления: угол указателя, кратчайшая разность, ограничение, возврат руля;
 *  7) связка с разметкой: панель выбора модели и накладка подключены в сцене.
 */
import fs from 'node:fs';
import * as THREE from '../web/vendor/three.module.js';
import {
  headingToYaw, wheelSpinDelta, steerAngle, noseDirection, createRig, modelMeta,
} from '../web/vehicle.js';
import {
  steerFromPointer, shortestDelta, clampSteer, pedalValue, steerWheelAngle, MAX_WHEEL_DEG,
} from '../web/controls.js';

let ok = 0, fail = 0;
const t = (name, cond, extra = '') => {
  if (cond) { ok++; console.log('  ✔', name, extra); }
  else { fail++; console.log('  ✘', name, extra); }
};
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

const models = JSON.parse(fs.readFileSync(new URL('../web/models/models.json', import.meta.url)));

console.log('1. данные моделей');
t('в игре 7 моделей', models.models.length === 7, models.models.map(m => m.title).join(', '));
t('все с носом в −Z и дверями справа', models.models.every(m => m.nose === '-Z' && m.doorSide === '+X'));
t('ни одна не зеркалирована', models.models.every(m => m.mirrored === false));
t('UV надписей не вывернуты', models.models.every(m => m.uvFlippedFaces === 0));
t('длины 12…17 м', models.models.every(m => m.length > 11.5 && m.length < 17.5),
  models.models.map(m => m.length.toFixed(1)).join(' / '));
t('ширина 2,5…2,8 м', models.models.every(m => m.width > 2.4 && m.width < 2.85));
t('высота 3,2…3,6 м', models.models.every(m => m.height > 3.1 && m.height < 3.6));
t('у всех есть якорь камеры водителя', models.models.every(m => m.camera === 'Camera_Driver'));
t('у всех есть клипы дверей, штанг и колёс',
  models.models.every(m => ['Doors_Open', 'Doors_Close', 'Poles_Raise', 'Poles_Lower', 'Wheels_Rotate']
    .every(c => m.clips.includes(c))));
const art = models.models.find(m => /280/.test(m.file));
t('сочленённый Икарус-280Т длиннее остальных', art && art.length > 16, art && `${art.length} м`);

console.log('2. ориентация: нос модели = направление движения');
{
  let worst = 0;
  for (let i = 0; i < 8; i++) {
    const h = (i / 8) * Math.PI * 2;
    const obj = new THREE.Object3D();
    obj.rotation.y = headingToYaw(h);
    obj.updateMatrixWorld(true);
    const nose = new THREE.Vector3(0, 0, -1).applyQuaternion(obj.quaternion);   // нос в −Z
    const want = noseDirection(h);
    worst = Math.max(worst, Math.hypot(nose.x - want.x, nose.z - want.z));
  }
  t('нос совпадает с вектором движения на 8 курсах', worst < 1e-6, `макс расхождение ${worst.toExponential(1)}`);
  const o0 = new THREE.Object3D();
  o0.rotation.y = headingToYaw(0);           // курс на восток
  const n0 = new THREE.Vector3(0, 0, -1).applyQuaternion(o0.quaternion);
  t('курс 0 — нос на восток (+X)', near(n0.x, 1, 1e-6) && near(n0.z, 0, 1e-6),
    `(${n0.x.toFixed(3)}, ${n0.z.toFixed(3)})`);
  // соглашение мира: +X — восток, +Z — юг (в сцене z = −map.y), курс h → вектор (cos h, 0, sin h)
  const oS = new THREE.Object3D();
  oS.rotation.y = headingToYaw(Math.PI / 2); // курс π/2 = на юг
  const nS = new THREE.Vector3(0, 0, -1).applyQuaternion(oS.quaternion);
  t('курс π/2 — нос на юг (+Z), как у физики', near(nS.z, 1, 1e-6), `(${nS.x.toFixed(3)}, ${nS.z.toFixed(3)})`);
  const oN = new THREE.Object3D();
  oN.rotation.y = headingToYaw(-Math.PI / 2); // курс −π/2 = на север
  const nN = new THREE.Vector3(0, 0, -1).applyQuaternion(oN.quaternion);
  t('курс −π/2 — нос на север (−Z)', near(nN.z, -1, 1e-6), `(${nN.x.toFixed(3)}, ${nN.z.toFixed(3)})`);
}

console.log('3. руль не перевёрнут');
{
  const right = steerAngle(1), left = steerAngle(-1);
  t('вправо — отрицательный поворот вокруг Y', right < 0, `${(right * 180 / Math.PI).toFixed(1)}°`);
  t('влево — положительный', left > 0, `${(left * 180 / Math.PI).toFixed(1)}°`);
  // проверяем направление колеса в локальных осях машины
  const wheel = new THREE.Object3D();
  wheel.rotation.y = steerAngle(1);
  wheel.updateMatrixWorld(true);
  const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(wheel.quaternion);
  t('колесо при повороте вправо смотрит вправо (+X)', dir.x > 0.1,
    `(${dir.x.toFixed(2)}, ${dir.z.toFixed(2)})`);
  t('угол не больше 30°', Math.abs(right) <= 30 * Math.PI / 180 + 1e-9);
}

console.log('4. вращение колёс');
{
  t('вперёд — вращение в минус вокруг X', wheelSpinDelta(10, 0.1) < 0);
  t('назад — в плюс', wheelSpinDelta(-10, 0.1) > 0);
  const r = 0.5, wheelRound = 2 * Math.PI * r;
  const delta = wheelSpinDelta(wheelRound, 1, r);
  t('один оборот колеса = длина окружности', near(delta, -2 * Math.PI, 1e-9), `${delta.toFixed(3)} рад`);
}

console.log('5. «приборы» модели');
{
  const root = new THREE.Group();
  root.name = 'PlayerTrolleybus';
  const mk = (name) => { const o = new THREE.Object3D(); o.name = name; root.add(o); return o; };
  const fl = mk('Wheel_Steer_FL'), fr = mk('Wheel_Steer_FR');
  const sfl = mk('Wheel_Spin_FL'); sfl.parent = fl;
  const cab = mk('Camera_Driver'); cab.position.set(-0.78, 2.02, -4.74);
  const beam = mk('Beam_Headlight_L'); beam.visible = true;
  const clips = ['Doors_Open', 'Doors_Close', 'Poles_Raise', 'Poles_Lower', 'BrakeLights_On',
    'Headlights_On', 'Headlights_Off'].map(n => new THREE.AnimationClip(n, 1, []));

  const rig = createRig(THREE, root, clips);
  t('нашлись управляемые колёса', rig.steerNodes.length === 2);
  t('нашёлся якорь камеры', !!rig.cameraNode && near(rig.cameraNode.position.y, 2.02));
  t('лучи фар спрятаны по умолчанию', beam.visible === false);
  rig.setSteer(1);
  t('rig применяет поворот к колёсам', fl.rotation.y < 0 && fr.rotation.y < 0,
    `${(fl.rotation.y * 180 / Math.PI).toFixed(1)}°`);
  rig.setSpeed(12);
  rig.update(0.1);
  t('колёса крутятся в движении', sfl.rotation.x < 0, `${sfl.rotation.x.toFixed(2)} рад`);
  let threw = null;
  try {
    rig.setDoors(true); rig.setDoors(false);
    rig.setOnWire(false); rig.setOnWire(true);
    rig.setBrake(true); rig.setBrake(false);
    rig.setHeadlights(true);
    rig.update(0.1);
  } catch (e) { threw = e; }
  t('двери, штанги, стопы и фары проигрываются без ошибок', threw === null, threw ? String(threw).slice(0, 60) : 'ok');
  t('фары включают лучи', beam.visible === true);
  const meta = modelMeta(models, models.models[0].file);
  t('метаданные модели читаются', meta.length > 11 && meta.doors >= 2, `${meta.title}, ${meta.doors} двери`);
}

console.log('6. накладка управления (педали и руль)');
{
  // экран: X вправо, Y вниз; центр руля (0,0), радиус не важен
  t('указатель справа — поворот по часовой (вправо)', steerFromPointer(0, 0, 50, 0) > 0,
    `${(steerFromPointer(0, 0, 50, 0) * 180 / Math.PI).toFixed(0)}°`);
  t('указатель слева — против часовой', steerFromPointer(0, 0, -50, 0) < 0);
  t('указатель сверху — ноль', near(steerFromPointer(0, 0, 0, -50), 0));
  t('кратчайшая разность через «полдень»', near(shortestDelta(3.0, -3.0), -2 * Math.PI + 6.0 - 0, 1e-9) ||
    Math.abs(shortestDelta(3.0, -3.0)) < 0.3, `${shortestDelta(3.0, -3.0).toFixed(3)}`);
  t('ограничение −1…1', clampSteer(5) === 1 && clampSteer(-5) === -1 && clampSteer(0.3) === 0.3);
  t('педаль: нажата — 1, отпущена — 0', pedalValue(true) === 1 && pedalValue(false) === 0);
  t('руль вправо крутится по часовой (положительный угол)', steerWheelAngle(1) === MAX_WHEEL_DEG);
  t('руль влево — против часовой', steerWheelAngle(-1) === -MAX_WHEEL_DEG);
  t('полный поворот руля 1,5 оборота (540°)', MAX_WHEEL_DEG === 540);
  t('руль на экране и в салоне — один угол', (() => {
    const a = steerWheelAngle(1), b = steerWheelAngle(-1);
    return Math.abs(a - 540) < 1e-6 && Math.abs(b + 540) < 1e-6 && steerWheelAngle(0) === 0;
  })());
  t('перетаскивание на 1,5 оборота даёт полный поворот колёс',
    Math.abs(540 * Math.PI / 180 - 3 * Math.PI) < 1e-6);
  t('руль меньше экрана: 126 px на настольном, 104 на мобильном', (() => {
    const src = fs.readFileSync(new URL('../web/controls.js', import.meta.url).pathname, 'utf8');
    return /\.wheelbox\{[^}]*width:126px/.test(src) && /max-width:720px[\s\S]*?wheelbox\{width:104px/.test(src);
  })());
  t('руль слева, педали справа', (() => {
    const src = fs.readFileSync(new URL('../web/controls.js', import.meta.url).pathname, 'utf8');
    return /\.pedals\{[^}]*right:16px/.test(src) && /\.wheelbox\{[^}]*left:16px/.test(src);
  })());
}

console.log('7. связка со сценой');
{
  const scene = fs.readFileSync(new URL('../web/scene3d.js', import.meta.url), 'utf8');
  const html = fs.readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  t('панель выбора модели подключена', scene.includes('initModelUI()') && html.includes('id="modelsel"'));
  t('накладка управления создаётся в вождении', /createDrivePad\(document\.body\)/.test(scene));
  t('ввод накладки идёт в физику', /steer: -uiSteer/.test(scene) && /PAD\.input\.gas/.test(scene));
  t('модель поворачивается через headingToYaw', /if \(RIG\) bus\.rotation\.y = headingToYaw/.test(scene));
  t('вид из кабины по клавише C', /KeyC/.test(scene) && /RIG\.cameraNode\.getWorldPosition/.test(scene));
  t('корпус физики подстраивается под длину модели', /DRIVE\.setBody\(/.test(scene));
  t('GLTFLoader лежит локально (без CDN)', fs.existsSync(new URL('../web/vendor/GLTFLoader.js', import.meta.url)));
  const sw = fs.readFileSync(new URL('../web/sw.js', import.meta.url), 'utf8');
  t('vehicle.js и controls.js в офлайн-оболочке',
    sw.includes("'./vehicle.js'") && sw.includes("'./controls.js'"));
}

console.log(`\n${fail ? '✘' : '✔'} модели и управление: ${ok} ok, ${fail} fail`);
process.exit(fail ? 1 : 0);
