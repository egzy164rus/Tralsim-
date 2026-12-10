/* Модели троллейбуса (web/models/*.glb из архива «trolleybus_all_models»).
 *
 * Что важно знать про модели (проверено scripts/check_models.py):
 *   единицы — метры, Y вверх, НОС СМОТРИТ В −Z, двери справа (+X), без отрицательного масштаба;
 *   надписи на табло не вывернуты (UV проверены по знаку площади граней).
 *
 * Здесь — только математика ориентации и «приборы» модели: колёса, руль, штанги,
 * двери, стопы. Загрузку GLB делает scene3d.js (GLTFLoader), чтобы этот модуль
 * можно было тестировать в Node без DOM и WebGL.
 */

/* Соглашение о курсе (одно на всю игру, иначе троллейбус ехал «задом наперёд»):
 *   физика (web/drive.js) двигает машину по мировому вектору (cos h, 0, sin h);
 *   у модели нос — локальный −Z.
 * Значит поворот по Y должен переводить (0,0,−1) ровно в (cos h, 0, sin h):
 *   x' = −sin θ = cos h,  z' = −cos θ = sin h  →  θ = atan2(−cos h, −sin h).
 * Раньше во втором аргументе стоял +sin h — модель смотрела на 180° мимо хода. */

/** Курс из физики (0 — на восток, дальше против часовой) → yaw модели с носом в −Z. */
export function headingToYaw(heading) {
  return Math.atan2(-Math.cos(heading), -Math.sin(heading));
}

/** Угол поворота колеса вокруг своей оси за кадр (радианы). Знак: вперёд — минус. */
export function wheelSpinDelta(speed, dt, radius = 0.5) {
  if (!radius) return 0;
  return -(speed * dt) / radius;
}

/** Угол поворота управляемых колёс (радианы) по вводу: uiSteer > 0 — вправо. */
export function steerAngle(uiSteer, maxDeg = 28) {
  const v = uiSteer < -1 ? -1 : uiSteer > 1 ? 1 : uiSteer;
  // правый поворот = отрицательный поворот вокруг Y (нос в −Z)
  return -v * (maxDeg * Math.PI) / 180;
}

/** Быстрая проверка: куда смотрит нос модели при данном курсе (для тестов и отладки). */
export function noseDirection(heading) {
  return { x: Math.cos(heading), z: Math.sin(heading) };
}

/** Габариты корпуса без штанг, дворников и лучей фар (они торчат вверх и назад). */
export function bodyBox(THREE, root) {
  const box = new THREE.Box3();
  const tmp = new THREE.Box3();
  const skip = /^(Pole_|Beam_|Glow_|Wiper_|Mirror_)/;
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    if (!o.isMesh || !o.geometry) return;
    let p = o, skipIt = false;
    while (p) { if (skip.test(p.name || '')) { skipIt = true; break; } p = p.parent; }
    if (skipIt) return;
    o.geometry.computeBoundingBox();
    tmp.copy(o.geometry.boundingBox).applyMatrix4(o.matrixWorld);
    box.union(tmp);
  });
  return box;
}

/** Руль в салоне: в GLB руль — часть слитого меша `Interior`, повернуть его нельзя.
 *  Поэтому в кабину ставится процедурный руль в точке `Camera_Driver` и крутится на тот же
 *  угол, что и руль на экране (1,5 оборота в каждую сторону). */
export function attachSteeringWheel(THREE, root, cameraNode, opts = {}) {
  if (!cameraNode) return null;
  const radius = opts.radius ?? 0.22;
  const g = new THREE.Group();
  g.name = 'SteeringWheel';
  const mat = new THREE.MeshStandardMaterial({ color: '#1c2026', roughness: 0.85, metalness: 0.15 });
  const hubMat = new THREE.MeshStandardMaterial({ color: '#2a3138', roughness: 0.6, metalness: 0.35 });

  const rim = new THREE.Mesh(new THREE.TorusGeometry(radius, radius * 0.09, 10, 28), mat);
  g.add(rim);
  const spoke = (len, rot) => {
    const b = new THREE.Mesh(new THREE.BoxGeometry(len, radius * 0.16, radius * 0.10), mat);
    b.position.x = len / 2 - radius * 0.06;
    const holder = new THREE.Group();
    holder.rotation.z = rot;
    holder.add(b);
    return holder;
  };
  g.add(spoke(radius, Math.PI));            // левая спица
  g.add(spoke(radius, 0));                  // правая
  g.add(spoke(radius * 0.95, -Math.PI / 2));// нижняя
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.22, radius * 0.22, radius * 0.18, 14), hubMat);
  hub.rotation.x = Math.PI / 2;
  g.add(hub);
  const mark = new THREE.Mesh(new THREE.BoxGeometry(radius * 0.09, radius * 0.3, radius * 0.06),
    new THREE.MeshStandardMaterial({ color: '#c9d3de', roughness: 0.5 }));
  mark.position.y = -radius * 0.72;
  g.add(mark);                              // метка «верх» — видно, насколько повёрнут руль

  // позиция камеры водителя в локальных координатах корпуса
  root.updateMatrixWorld(true);
  const camPos = new THREE.Vector3();
  cameraNode.getWorldPosition(camPos);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  camPos.applyMatrix4(inv);
  g.position.set(camPos.x, camPos.y - (opts.down ?? 0.38), camPos.z - (opts.forward ?? 0.70));
  g.rotation.x = opts.tilt ?? -0.28;        // наклон рулевой колонки
  root.add(g);
  return g;
}

const CLIPS = {
  doorsOpen: 'Doors_Open', doorsClose: 'Doors_Close',
  polesRaise: 'Poles_Raise', polesLower: 'Poles_Lower',
  brake: 'BrakeLights_On', headlightsOn: 'Headlights_On', headlightsOff: 'Headlights_Off',
  wipers: 'Wipers_On',
};

/** «Приборы» загруженной модели: колёса, руль, штанги, двери, стопы. */
export function createRig(THREE, root, animations = []) {
  const mixer = new THREE.AnimationMixer(root);
  const actions = new Map();
  for (const clip of animations) actions.set(clip.name, mixer.clipAction(clip));

  const find = (n) => root.getObjectByName(n) || null;
  const steerNodes = ['Wheel_Steer_FL', 'Wheel_Steer_FR', 'Wheel_Steer_RL', 'Wheel_Steer_RR']
    .map(find).filter(Boolean);
  const spinNodes = ['Wheel_Spin_FL', 'Wheel_Spin_FR', 'Wheel_Spin_RL', 'Wheel_Spin_RR',
    'Wheel_Spin_ML', 'Wheel_Spin_MR']
    .map(find).filter(Boolean);
  const cameraNode = find('Camera_Driver');
  const steeringWheel = attachSteeringWheel(THREE, root, cameraNode);
  // штанги: их поворотом управляем сами (в клипах есть только грубые «поднять/опустить»)
  const polePivots = [];
  root.traverse((o) => {
    if (/^Pole_[LR]_Pivot$/.test(o.name || '')) polePivots.push({ node: o, base: o.quaternion.clone() });
  });

  const beams = [];
  root.traverse((o) => {
    if (o.name && /^Beam_/.test(o.name)) { o.visible = false; beams.push(o); }
    if (o.isMesh) {
      o.castShadow = true;
      o.receiveShadow = true;
      // стекло не должно отбрасывать плотную тень
      if (/Glass/i.test(o.name || '')) o.castShadow = false;
    }
  });

  const play = (name, { loop = false, fade = 0.25, clamp = true } = {}) => {
    const a = actions.get(name);
    if (!a) return null;
    a.reset();
    a.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, loop ? Infinity : 1);
    a.clampWhenFinished = clamp;
    a.fadeIn(fade).play();
    return a;
  };
  const stop = (name, fade = 0.2) => {
    const a = actions.get(name);
    if (a) a.fadeOut(fade);
  };

  const state = { speed: 0, steer: 0, wheelDeg: 0, doors: false, onWire: true, brake: false,
                  headlights: false, spin: 0, wipers: false,
                  poleSlip: 0, poleTarget: 0, t: 0 };

  return {
    root, mixer, cameraNode, steerNodes, spinNodes, steeringWheel, polePivots, state, actions,
    /** скорость (м/с) и поворот колёс; знаки — как в физике */
    setSpeed(v) { state.speed = v; },
    setSteer(uiSteer) {
      state.steer = steerAngle(uiSteer);
      for (const n of steerNodes) n.rotation.y = state.steer;
    },
    /** Угол руля в градусах — тот же, что у накладки на экране (положительный — вправо). */
    setWheelAngle(deg) {
      state.wheelDeg = deg;
      if (steeringWheel) steeringWheel.rotation.z = -deg * Math.PI / 180;
    },
    setDoors(open) {
      if (state.doors === open) return;
      state.doors = open;
      play(open ? CLIPS.doorsOpen : CLIPS.doorsClose);
    },
    /** Штанги: на проводе — прижаты, без провода — плавно уходят назад и покачиваются. */
    setOnWire(on) {
      if (state.onWire === on) return;
      state.onWire = on;
      state.poleTarget = on ? 0 : 1;
    },
    /** Ручной наклон штанг 0…1 (для отладки и схода с провода). */
    setPoleSlip(v) {
      state.poleSlip = Math.max(0, Math.min(1, v));
      state.poleTarget = state.poleSlip;
    },
    setBrake(on) {
      if (state.brake === on) return;
      state.brake = on;
      if (on) play(CLIPS.brake, { clamp: true }); else stop(CLIPS.brake);
    },
    setHeadlights(on) {
      if (state.headlights === on) return;
      state.headlights = on;
      play(on ? CLIPS.headlightsOn : CLIPS.headlightsOff);
      for (const b of beams) b.visible = on;
    },
    setWipers(on) {
      if (state.wipers === on) return;
      state.wipers = on;
      if (on) play(CLIPS.wipers, { loop: true }); else stop(CLIPS.wipers);
    },
    /** крутим колёса, штанги и анимации; вызывать каждый кадр */
    update(dt) {
      state.t += dt;
      state.spin += wheelSpinDelta(state.speed, dt);
      for (const n of spinNodes) n.rotation.x = state.spin;

      // наклон штанг: цель 0 — на проводе, 1 — сорвались; идём к цели плавно
      const goal = state.poleTarget || 0;
      const d = goal - state.poleSlip;
      if (Math.abs(d) > 1e-4) {
        const step = Math.min(Math.abs(d), dt * 2.4);
        state.poleSlip += Math.sign(d) * step;
      }
      if (polePivots.length) {
        const sway = state.poleSlip > 0.02 ? Math.sin(state.t * 9) * 0.05 * state.poleSlip : 0;
        const angle = -(0.55 * state.poleSlip + sway);      // назад по ходу (нос в −Z)
        for (const p of polePivots) {
          p.node.quaternion.copy(p.base).multiply(
            new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), angle));
        }
      }
      mixer.update(dt);
    },
  };
}

/** Метаданные модели из web/models/models.json (или разумные значения по умолчанию). */
export function modelMeta(modelsDoc, file) {
  const m = ((modelsDoc && modelsDoc.models) || []).find(x => x.file === file);
  return m || { file, title: 'Троллейбус', length: 12.2, width: 2.6, height: 3.4, groundOffset: 0, doors: 3 };
}
