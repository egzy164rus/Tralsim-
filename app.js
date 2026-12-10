/* Выбор движка: WebGL есть → 3D, иначе → 2D-план (Canvas 2D). */
import { setupPWA } from './pwa.js';
try { setupPWA(); } catch (e) { console.warn('PWA: ', e && e.message); }
const WEBGL = (() => {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') || c.getContext('webgl'));
  } catch (e) { return false; }
})();

const want = new URLSearchParams(location.search).get('engine');
const use3D = want === '3d' ? true : want === '2d' ? false : WEBGL;

try {
  if (use3D) await import('./scene3d.js');
  else await import('./scene2d.js');
} catch (e) {
  window.__fail && window.__fail('Не удалось запустить карту: ' + (e.message || e));
  window.__bootOK = false;
}
