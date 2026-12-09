/* Табло остановки: название, номера маршрутов, интервал и ближайшие отправления.
 *
 * `boardLines` — чистая логика (проверяется в Node), `drawBoard` — отрисовка на canvas
 * и превращение в текстуру THREE. Раньше на всех павильонах висела одна и та же
 * картинка «ТРОЛЛЕЙБУС 7 · 12 · 14 · 17», без названия остановки и расписания.
 */
import { nextDepartures, formatClock, SHIFT_START } from './schedule.js';

/**
 * Что писать на табло.
 * @param {{name?:string, routes?:number[], schedule?:object, stopIndex?:number, now?:number}} p
 */
export function boardLines({ name, routes, schedule, stopIndex, now } = {}) {
  const list = (routes && routes.length ? routes : [7, 12, 14, 17]).map(String);
  const title = (name && String(name).trim()) || 'Остановка';
  const interval = schedule ? Math.round(schedule.headway / 60) : 8;
  const times = schedule
    ? nextDepartures(schedule, stopIndex || 0, now ?? SHIFT_START, 4)
    : ['06:12', '06:20', '06:28', '06:36'];
  return {
    title,
    routes: list.join(' · '),
    interval: `каждые ${interval} мин`,
    times,
    footer: 'МУП «Челябгортранс» · оплата проезда при входе',
  };
}

/** Рисует табло в 2D-контекст (размер холста задаёт вызывающий). */
export function drawBoard(g, w, h, lines) {
  g.fillStyle = '#f4f6f8';
  g.fillRect(0, 0, w, h);
  g.strokeStyle = '#1d5aa8';
  g.lineWidth = Math.max(4, w / 64);
  g.strokeRect(g.lineWidth / 2, g.lineWidth / 2, w - g.lineWidth, h - g.lineWidth);

  // синяя шапка с номерами маршрутов
  const head = Math.round(h * 0.30);
  g.fillStyle = '#1d5aa8';
  g.fillRect(0, 0, w, head);
  g.fillStyle = '#ffffff';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = `bold ${Math.round(head * 0.62)}px system-ui, sans-serif`;
  g.fillText(lines.routes, w / 2, head * 0.52);

  // название остановки
  g.fillStyle = '#20262d';
  g.font = `bold ${Math.round(h * 0.13)}px system-ui, sans-serif`;
  const maxW = w * 0.92;
  let title = lines.title;
  while (g.measureText(title).width > maxW && title.length > 4) title = title.slice(0, -2);
  if (title !== lines.title) title += '…';
  g.fillText(title, w / 2, head + h * 0.16);

  // интервал
  g.fillStyle = '#4a5563';
  g.font = `${Math.round(h * 0.085)}px system-ui, sans-serif`;
  g.fillText(lines.interval, w / 2, head + h * 0.33);

  // ближайшие отправления
  g.fillStyle = '#20262d';
  g.font = `bold ${Math.round(h * 0.105)}px ui-monospace, monospace`;
  g.fillText((lines.times || []).join('   '), w / 2, head + h * 0.50);
  g.fillStyle = '#7c8794';
  g.font = `${Math.round(h * 0.055)}px system-ui, sans-serif`;
  g.fillText(lines.footer, w / 2, h - h * 0.06);
  return g;
}

/** Текстура табло для THREE (в браузере). */
export function makeBoardTexture(THREE, lines, size = { w: 384, h: 256 }) {
  const c = document.createElement('canvas');
  c.width = size.w; c.height = size.h;
  drawBoard(c.getContext('2d'), size.w, size.h, lines);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/** Подпись текущего времени смены (для подсказки в панели). */
export function clockText(nowSec) {
  return formatClock(nowSec ?? SHIFT_START);
}
