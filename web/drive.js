/* Физика троллейбуса: коллизии на сетке + движение.
   Чистая математика без THREE — чтобы её можно было прогонять тестами в Node
   (scripts/test_drive.mjs) и в браузере одним и тем же кодом. */

export function createDrive(opts = {}) {
  const D = {
    cell: opts.cell || 42,
    grid: new Map(),
    count: 0,                 // сколько раз боксы разложены по ячейкам
    boxes: 0,                 // сколько добавлено боксов
    x: 0, z: 0, heading: 0, speed: 0,
    lastHit: null,            // {x,z} точка последнего столкновения
    hits: 0,                  // всего столкновений с момента reset
    // настройки движения
    accel: 2.6, brake: 3.2, vmax: 16.5, vrev: -4.5,   // сервисный тормоз троллейбуса ~3 м/с²
    drag: 0.9, steerRate: 0.55,                       // накат + сопротивление
    grip: 1.0,                                        // сцепление: 1 — асфальт, 1,25 — посыпано, 0,9 — снег
    // корпус: три окружности вдоль оси
    circles: [-4.2, 0, 4.2], radius: 1.45,       // корпус по умолчанию: ~11 м × 2,9 м
    maxBox: 220,              // боксы больше этого — мусор, пропускаем
  };

  D.clear = function () {
    D.grid.clear();
    D.count = 0;
    D.boxes = 0;
  };

  // бокс в координатах карты (x, y) → мир (x, z = -y)
  /* Подгоняем корпус под выбранную модель: длина/ширина в метрах.
     Круги расставляем вдоль оси, чтобы сочленённый Икарус-280Т не «резал» столбы на повороте. */
  D.setBody = function (length, width) {
    const r = Math.max(1.05, (width || 2.6) / 2);
    const half = Math.max(0, (length || 12) / 2 - r);
    const n = Math.max(3, Math.round((2 * half) / 2.6) + 1);
    D.circles = [];
    for (let i = 0; i < n; i++) D.circles.push(-half + (2 * half) * (i / (n - 1)));
    D.radius = r;
    return { circles: D.circles.slice(), radius: r };
  };

  D.addMapBox = function (x, y, hw, hh) {
    D.addBox(x - hw, -y - hh, x + hw, -y + hh);
  };

  // полигон здания (точное попадание вместо грубого AABB) — координаты карты
  D.addPolyMap = function (ring) {
    if (!ring || ring.length < 3) return;
    let minx = 1e18, maxx = -1e18, minz = 1e18, maxz = -1e18;
    const pts = [];
    for (const q of ring) {
      const x = q[0], z = -q[1];
      pts.push([x, z]);
      if (x < minx) minx = x; if (x > maxx) maxx = x;
      if (z < minz) minz = z; if (z > maxz) maxz = z;
    }
    if (maxx - minx > D.maxBox || maxz - minz > D.maxBox) return;
    const rec = { poly: true, minx, minz, maxx, maxz, pts };
    const c = D.cell;
    const gx0 = Math.floor(minx / c), gx1 = Math.floor(maxx / c);
    const gz0 = Math.floor(minz / c), gz1 = Math.floor(maxz / c);
    if ((gx1 - gx0 + 1) * (gz1 - gz0 + 1) > 40000) return;
    for (let gx = gx0; gx <= gx1; gx++) for (let gz = gz0; gz <= gz1; gz++) {
      const k = gx + '|' + gz;
      let list = D.grid.get(k);
      if (!list) { list = []; D.grid.set(k, list); }
      list.push(rec);
      D.count++;
    }
    D.boxes++;
  };

  function polyHits(rec, x, z, r) {
    if (x < rec.minx - r || x > rec.maxx + r || z < rec.minz - r || z > rec.maxz + r) return false;
    const pts = rec.pts;
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const xi = pts[i][0], zi = pts[i][1], xj = pts[j][0], zj = pts[j][1];
      if (((zi > z) !== (zj > z)) && (x < (xj - xi) * (z - zi) / (zj - zi) + xi)) inside = !inside;
      const dx = xj - xi, dz = zj - zi;
      const L2 = dx * dx + dz * dz || 1;
      let t = ((x - xi) * dx + (z - zi) * dz) / L2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const px = xi + dx * t, pz = zi + dz * t;
      if ((x - px) * (x - px) + (z - pz) * (z - pz) < r * r) return true;
    }
    return inside;
  }

  D.addBox = function (minx, minz, maxx, maxz) {
    const cx = (minx + maxx) / 2, cz = (minz + maxz) / 2;
    const hx = (maxx - minx) / 2, hz = (maxz - minz) / 2;
    if (hx <= 0 || hz <= 0) return;
    if (hx > D.maxBox || hz > D.maxBox) return;
    const c = D.cell;
    const gx0 = Math.floor((cx - hx) / c), gx1 = Math.floor((cx + hx) / c);
    const gz0 = Math.floor((cz - hz) / c), gz1 = Math.floor((cz + hz) / c);
    // защита от боксов, размазанных по тысячам ячеек
    if ((gx1 - gx0 + 1) * (gz1 - gz0 + 1) > 40000) return;
    const rec = [cx, cz, hx, hz];
    for (let gx = gx0; gx <= gx1; gx++) for (let gz = gz0; gz <= gz1; gz++) {
      const k = gx + '|' + gz;
      let list = D.grid.get(k);
      if (!list) { list = []; D.grid.set(k, list); }
      list.push(rec);
      D.count++;
    }
    D.boxes++;
  };

  D.circleHits = function (x, z, r) {
    const c = D.cell;
    const gx0 = Math.floor((x - r) / c), gx1 = Math.floor((x + r) / c);
    const gz0 = Math.floor((z - r) / c), gz1 = Math.floor((z + r) / c);
    for (let gx = gx0; gx <= gx1; gx++) for (let gz = gz0; gz <= gz1; gz++) {
      const list = D.grid.get(gx + '|' + gz);
      if (!list) continue;
      for (let i = 0; i < list.length; i++) {
        const b = list[i];
        if (b.poly) {
          if (polyHits(b, x, z, r)) {
            D.lastHit = { x: (b.minx + b.maxx) / 2, z: (b.minz + b.maxz) / 2 };
            return true;
          }
          continue;
        }
        const dx = Math.max(Math.abs(x - b[0]) - b[2], 0);
        const dz = Math.max(Math.abs(z - b[1]) - b[3], 0);
        if (dx * dx + dz * dz < r * r) {
          D.lastHit = { x: b[0], z: b[1] };
          return true;
        }
      }
    }
    return false;
  };

  // упрётся ли корпус, если поставить его в точку (x, z) с курсом heading
  D.blocked = function (x, z, heading) {
    const fx = Math.cos(heading), fz = Math.sin(heading);
    for (let i = 0; i < D.circles.length; i++) {
      const off = D.circles[i];
      if (D.circleHits(x + fx * off, z + fz * off, D.radius)) return true;
    }
    return false;
  };

  /** Сцепление с дорогой: 1 — обычный асфальт, 1,25 — посыпано песком, 0,9 — снег/лёд. */
  D.setGrip = function (g) {
    D.grip = Math.max(0.5, Math.min(1.6, Number(g) || 1));
    return D.grip;
  };

  D.reset = function (x, z, heading) {
    D.x = x; D.z = z; D.heading = heading || 0;
    D.speed = 0; D.hits = 0; D.lastHit = null;
  };

  /* Один шаг физики. input: {gas, brake, left, right, boost} (логические).
     Возвращает {x, z, speed, collided}. */
  D.step = function (dt, input) {
    const gas = !!(input && input.gas), back = !!(input && input.brake);
    const left = !!(input && input.left), right = !!(input && input.right);
    const boost = !!(input && input.boost);

    // продольная динамика
    D.braking = false;
    if (gas) D.speed += D.accel * (boost ? 1.8 : 1) * Math.min(1.15, D.grip) * dt;
    else if (back) {
      // тормоз: гасим ход сервисным тормозом, у остановки плавно трогаемся назад
      D.speed -= (D.speed > 0.2 ? D.brake * D.grip : 1.5) * dt;
      D.braking = true;
    } else D.speed -= Math.sign(D.speed) * D.drag * dt;
    const vmax = D.vmax * (boost ? 1.25 : 1);
    D.speed = Math.max(D.vrev, Math.min(vmax, D.speed));
    if (Math.abs(D.speed) < 0.05) D.speed = 0;

    /* Руль: аналоговый вход (input.steer, −1…1, положительный — влево) или клавиши.
     * Мир: +X — восток, +Z — юг, курс h даёт вектор движения (cos h, 0, sin h).
     * При таком соглашении рост курса — это поворот ВПРАВО, поэтому «влево» его уменьшает.
     * Раньше стоял «+=» — и руль работал наоборот: жмёшь влево, машину ведёт вправо. */
    const analog = (input && typeof input.steer === 'number') ? input.steer : null;
    const steer = analog !== null ? analog : ((left ? 1 : 0) - (right ? 1 : 0));
    if (Math.abs(steer) > 0.02 && Math.abs(D.speed) > 0.2) {
      const rate = D.steerRate * Math.min(1, Math.abs(D.speed) / 8);
      D.heading -= steer * rate * dt * Math.sign(D.speed);
    }
    D.steerVis = steer;                     // для наглядного поворота колёс

    // перемещение с проверкой коллизий (скольжение по осям, иначе отскок)
    const nx = D.x + Math.cos(D.heading) * D.speed * dt;
    const nz = D.z + Math.sin(D.heading) * D.speed * dt;
    let collided = false;
    if (!D.blocked(nx, nz, D.heading)) {
      D.x = nx; D.z = nz;
    } else if (!D.blocked(nx, D.z, D.heading)) {
      D.x = nx; D.speed *= 0.9; collided = true;
    } else if (!D.blocked(D.x, nz, D.heading)) {
      D.z = nz; D.speed *= 0.9; collided = true;
    } else {
      D.speed = -D.speed * 0.15; collided = true;
    }
    // удар засчитываем только на ходу: если машина стоит вплотную (или внутри бокса),
    // это не столкновение, иначе счётчик набивал десятки «столкновений» на месте
    if (collided && Math.abs(D.speed) > 0.6) D.hits++;
    return { x: D.x, z: D.z, speed: D.speed, collided };
  };

  return D;
}
