/* Высоты рельефа.
 *
 * web/terrain.json — сетка 30 м из SRTM (см. scripts/fetch_terrain.py).
 * Координаты сетки — в метрах карты (как у слоёв map.json): x на восток, y на север.
 * Высоты отсчитаны от медианной высоты района, поэтому центр города ≈ 0,
 * бор выше, пойма Миасса ниже. В сцене мир: (x, h, -y), т.е. world z = -map y.
 */

export function createTerrain(doc) {
  const x0 = doc.origin[0], y0 = doc.origin[1];
  const step = doc.step, nx = doc.nx, ny = doc.ny, d = doc.data;

  /** высота в точке карты (метры карты).
   *
   * Поверхность кусочно-плоская: каждая ячейка сетки разбита диагональю h00–h11
   * на два треугольника — ровно так же, как её рисует плита земли (PlaneGeometry).
   * Раньше здесь было билинейное сглаживание, и дороги, разложенные по нему,
   * не совпадали с треугольниками плиты: в складках рельефа трава выходила выше
   * асфальта (в городе — до 1,2 м). Теперь плита и все слои считают одну и ту же
   * функцию, поэтому зазор слоя дороги (0,78 м) всегда остаётся зазором.
   */
  function height(x, y) {
    let fx = (x - x0) / step, fy = (y - y0) / step;
    fx = fx < 0 ? 0 : (fx > nx - 1.001 ? nx - 1.001 : fx);
    fy = fy < 0 ? 0 : (fy > ny - 1.001 ? ny - 1.001 : fy);
    const ix = fx | 0, iy = fy | 0, tx = fx - ix, ty = fy - iy;
    const i0 = iy * nx + ix;
    const h00 = d[i0], h10 = d[i0 + 1], h01 = d[i0 + nx], h11 = d[i0 + nx + 1];
    return tx >= ty
      ? h00 + (h10 - h00) * tx + (h11 - h10) * ty          // треугольник h00–h10–h11
      : h00 + (h11 - h01) * tx + (h01 - h00) * ty;         // треугольник h00–h01–h11
  }

  /** высота в мировых координатах (x, z) — то, что нужно мешам и камере */
  function heightWorld(wx, wz) { return height(wx, -wz); }

  /** уклон в точке, % (по градиенту сетки) */
  function slope(x, y) {
    const e = step * 0.5;
    const gx = (height(x + e, y) - height(x - e, y)) / (2 * e);
    const gy = (height(x, y + e) - height(x, y - e)) / (2 * e);
    return Math.sqrt(gx * gx + gy * gy) * 100;
  }

  return {
    ready: true, step, nx, ny, origin: [x0, y0], base: doc.base,
    minH: doc.minH, maxH: doc.maxH, height, heightWorld, slope,
  };
}

export async function loadTerrain(url = './terrain.json') {
  const r = await fetch(url);
  if (!r.ok) throw new Error('terrain.json: HTTP ' + r.status);
  return createTerrain(await r.json());
}

/** Сдвигает вершины геометрии по высоте рельефа (плоские слои, стены, провода). */
export function displaceGeometry(geo, heightWorld, THREE) {
  const pos = geo.attributes.position;
  if (!pos) return 0;
  let moved = 0;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i);
    const h = heightWorld(x, z);
    if (h !== 0) { pos.setY(i, pos.getY(i) + h); moved++; }
  }
  if (moved) { pos.needsUpdate = true; geo.computeBoundingSphere(); geo.computeBoundingBox(); }
  return moved;
}

/** Переносит всю сцену на рельеф. Возвращает статистику.
 *  Крупные слитые меши (дороги, кварталы, стены, провода) — сдвиг каждой вершины;
 *  мелкие объекты (павильоны, столбы, знаки) — сдвиг объекта целиком;
 *  InstancedMesh (деревья, сугробы, припаркованные машины) — сдвиг экземпляров.
 */
export function applyTerrainToScene(scene, terr, THREE, opts = {}) {
  const stats = { meshes: 0, inst: 0, verts: 0, skipped: 0 };
  if (!terr || !terr.ready) return stats;
  const skip = opts.skip || new Set();
  scene.updateMatrixWorld(true);
  const v = new THREE.Vector3(), p = new THREE.Vector3(), q = new THREE.Quaternion(), sc = new THREE.Vector3();
  const m = new THREE.Matrix4(), mw = new THREE.Matrix4(), mi = new THREE.Matrix4();

  scene.traverse((o) => {
    const geo = o.geometry;
    if (!geo || !geo.attributes || !geo.attributes.position) return;
    if (o.userData && o.userData.noTerrain) { stats.skipped++; return; }
    if (skip.has(o)) { stats.skipped++; return; }

    if (o.isInstancedMesh) {
      mw.copy(o.matrixWorld); mi.copy(mw).invert();
      for (let i = 0; i < o.count; i++) {
        o.getMatrixAt(i, m);
        m.premultiply(mw);
        m.decompose(p, q, sc);
        p.y += terr.heightWorld(p.x, p.z);
        m.compose(p, q, sc);
        m.premultiply(mi);
        o.setMatrixAt(i, m);
      }
      o.instanceMatrix.needsUpdate = true;
      if (o.computeBoundingSphere) o.computeBoundingSphere();
      stats.inst++;
      return;
    }

    if (!geo.boundingBox) geo.computeBoundingBox();
    const bb = geo.boundingBox;
    const size = Math.max(bb.max.x - bb.min.x, bb.max.z - bb.min.z);

    if (size < (opts.smallSize || 400)) {            // мелкий объект — сдвигаем целиком
      o.getWorldPosition(v);
      const h = terr.heightWorld(v.x, v.z);
      if (h) { o.position.y += h; stats.meshes++; }
      return;
    }

    const pos = geo.attributes.position;
    const e = o.matrixWorld.elements;
    if (e[12] === 0 && e[13] === 0 && e[14] === 0) {  // вершины уже в мировых координатах
      const arr = pos.array;
      for (let i = 0; i < pos.count; i++) {
        const j = i * 3;
        const h = terr.heightWorld(arr[j], arr[j + 2]);
        if (h) { arr[j + 1] += h; stats.verts++; }
      }
    } else {
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
        const h = terr.heightWorld(v.x, v.z);
        if (h) { v.y += h; v.applyMatrix4(mi.copy(o.matrixWorld).invert()); pos.setXYZ(i, v.x, v.y, v.z); stats.verts++; }
      }
    }
    pos.needsUpdate = true;
    geo.computeBoundingSphere(); geo.computeBoundingBox();
    stats.meshes++;
  });
  return stats;
}
