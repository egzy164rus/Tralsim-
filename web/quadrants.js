/* Какие районы карты (файлы map_*.json) нужны для выбранного маршрута.
 *
 * Маршруты троллейбуса длиннее базового района: чтобы под колёсами была дорога,
 * а не поле, недостающие районы подключаются автоматически. Чистые функции —
 * их проверяет scripts/test_quadrants.mjs, без DOM и Three.js.
 */

const M_PER_DEG_LAT = 111320;

/** Перевод локальных метров карты в широту/долготу (как в meta.origin у map.json). */
export function toLatLon(origin, x, y) {
  const lat = origin[0] + y / M_PER_DEG_LAT;
  const lon = origin[1] + x / (M_PER_DEG_LAT * Math.cos(origin[0] * Math.PI / 180));
  return [lat, lon];
}

/** Габариты маршрута в градусах: [юг, запад, север, восток]. */
export function routeBBox(route, origin) {
  let s = Infinity, w = Infinity, n = -Infinity, e = -Infinity;
  for (const p of (route && route.path) || []) {
    const [lat, lon] = toLatLon(origin, p[0], p[1]);
    if (lat < s) s = lat;
    if (lat > n) n = lat;
    if (lon < w) w = lon;
    if (lon > e) e = lon;
  }
  return Number.isFinite(s) ? [s, w, n, e] : null;
}

/** Доля точек маршрута внутри bbox (0…1). */
export function coverage(route, origin, bbox) {
  if (!bbox || !route || !route.path || !route.path.length) return 0;
  let inside = 0;
  for (const p of route.path) {
    const [lat, lon] = toLatLon(origin, p[0], p[1]);
    if (lat >= bbox[0] && lat <= bbox[2] && lon >= bbox[1] && lon <= bbox[3]) inside++;
  }
  return inside / route.path.length;
}

/** Ключи районов, по которым проходит маршрут (минимум `minPart` его точек). */
export function quadrantsForRoute(route, list, origin, minPart = 0.02) {
  const out = new Set();
  for (const q of list || []) {
    if (!q.bbox) continue;
    if (coverage(route, origin, q.bbox) >= minPart) out.add(q.key || q.file);
  }
  return out;
}

/** Доля маршрута, покрытая всеми загруженными районами (для тестов и предупреждений). */
export function coveredPart(route, list, origin) {
  if (!route || !route.path || !route.path.length) return 0;
  const boxes = (list || []).filter(q => q.bbox).map(q => q.bbox);
  let inside = 0;
  for (const p of route.path) {
    const [lat, lon] = toLatLon(origin, p[0], p[1]);
    if (boxes.some(b => lat >= b[0] && lat <= b[2] && lon >= b[1] && lon <= b[3])) inside++;
  }
  return inside / route.path.length;
}
