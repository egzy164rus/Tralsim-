/* Управление троллейбусом: две педали и руль.
 *
 * Всё, что касается DOM, живёт в createDrivePad(); математика вынесена в чистые
 * функции (steerFromPointer, clampSteer, pedalValue) — их проверяет scripts/test_vehicle.mjs.
 *
 * Соглашение о знаках (важно, чтобы ничего не «отзеркалилось»):
 *   uiSteer > 0 — поворот ВПРАВО (руль крутится по часовой стрелке),
 *   uiSteer < 0 — влево.
 * В физике (web/drive.js) наоборот: положительный steer увеличивает heading,
 * то есть поворачивает влево. Поэтому в сцену уходит -uiSteer.
 */

export const MAX_WHEEL_DEG = 540;      // 1,5 оборота в каждую сторону (как у настоящего руля)
export const WHEEL_TURNS = MAX_WHEEL_DEG / 360;          // 1,5
const MAX_DRAG_RAD = MAX_WHEEL_DEG * Math.PI / 180;     // провернуть на столько — полный поворот колёс
const RETURN_RATE = 5.5;               // скорость возврата руля в центр, 1/с

/** Угол указателя относительно центра руля: 0 — вверх, положительный — по часовой. */
export function steerFromPointer(cx, cy, x, y) {
  return Math.atan2(x - cx, cy - y);   // экран: Y вниз, поэтому так
}

/** Кратчайшая разница углов в диапазоне (−π, π]. */
export function shortestDelta(from, to) {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

export function clampSteer(v) {
  return v < -1 ? -1 : v > 1 ? 1 : v;
}

/** Значение педали: нажали — 1, плавно отпустили — 0. */
export function pedalValue(pressed) {
  return pressed ? 1 : 0;
}

/** Визуальный угол руля в градусах по значению uiSteer (положительный — вправо/по часовой). */
export function steerWheelAngle(uiSteer) {
  return clampSteer(uiSteer) * MAX_WHEEL_DEG;
}

const CSS = `
.drivepad{position:fixed;inset:auto 0 0 0;height:0;pointer-events:none;z-index:40}
.drivepad .pedals{position:fixed;right:16px;bottom:16px;display:flex;gap:12px;pointer-events:auto}
.drivepad .pedal{width:72px;height:80px;border-radius:14px;border:1px solid #2c3644;background:linear-gradient(#232c37,#161d25);
  color:#cfd8e3;font:600 12px/1.1 system-ui,sans-serif;letter-spacing:.06em;display:flex;align-items:flex-end;
  justify-content:center;padding-bottom:8px;user-select:none;touch-action:none;box-shadow:0 6px 18px rgba(0,0,0,.45)}
.drivepad .pedal span{opacity:.85}
.drivepad .pedal.brake{background:linear-gradient(#4a2323,#2a1414);border-color:#5c2b2b}
.drivepad .pedal.gas{background:linear-gradient(#1f3a2b,#12211a);border-color:#2c5340}
.drivepad .pedal.pressed{transform:translateY(3px);box-shadow:0 2px 8px rgba(0,0,0,.6) inset}
.drivepad .pedal.gas.pressed{background:linear-gradient(#2a5c40,#16321f)}
.drivepad .pedal.brake.pressed{background:linear-gradient(#6d3131,#3a1a1a)}
.drivepad .wheelbox{position:fixed;left:16px;bottom:14px;width:126px;height:126px;pointer-events:auto;
  touch-action:none;filter:drop-shadow(0 6px 16px rgba(0,0,0,.5))}
.drivepad svg{width:100%;height:100%;display:block}
.drivepad .hint{position:fixed;left:50%;bottom:6px;max-width:60vw;overflow:hidden;text-overflow:ellipsis;transform:translateX(-50%);color:#8b97a5;
  font:12px/1.2 system-ui,sans-serif;pointer-events:none;white-space:nowrap}
@media (max-width:720px){
  .drivepad .pedal{width:62px;height:70px;font-size:11px}
  .drivepad .wheelbox{width:104px;height:104px}
}
`;

const WHEEL_SVG = `
<svg viewBox="-100 -100 200 200" aria-label="руль">
  <circle r="92" fill="#141a21" stroke="#2c3644" stroke-width="2"/>
  <g id="wheelrot">
    <circle r="78" fill="none" stroke="#3a4553" stroke-width="14"/>
    <circle r="78" fill="none" stroke="#5a6a7d" stroke-width="3" stroke-dasharray="6 18" opacity=".7"/>
    <rect x="-9" y="-78" width="18" height="72" rx="8" fill="#39434f"/>
    <rect x="-74" y="-6" width="148" height="16" rx="8" fill="#39434f"/>
    <rect x="-64" y="-64" width="54" height="16" rx="8" fill="#39434f" transform="rotate(24)"/>
    <rect x="10" y="-64" width="54" height="16" rx="8" fill="#39434f" transform="rotate(-24)"/>
    <circle r="20" fill="#202832" stroke="#445063" stroke-width="2"/>
    <path d="M0 -18 L6 -4 L-6 -4 Z" fill="#6f7f92"/>
  </g>
</svg>`;

/** Создаёт накладку управления. Возвращает объект с текущим вводом. */
export function createDrivePad(host = document.body) {
  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);

  const root = document.createElement('div');
  root.className = 'drivepad';
  root.innerHTML = `
    <div class="pedals">
      <button class="pedal brake" data-pedal="brake" aria-label="тормоз"><span>ТОРМОЗ</span></button>
      <button class="pedal gas" data-pedal="gas" aria-label="газ"><span>ГАЗ</span></button>
    </div>
    <div class="wheelbox">${WHEEL_SVG}</div>
    <div class="hint">W/S или педали · A/D или руль · C — вид из кабины · Esc — выйти</div>`;
  host.appendChild(root);

  const input = { gas: 0, brake: 0, steer: 0 };
  const pressed = { gas: false, brake: false };
  const wheel = root.querySelector('#wheelrot');
  const wheelBox = root.querySelector('.wheelbox');

  const setPressed = (name, on) => {
    pressed[name] = on;
    const el = root.querySelector(`.pedal.${name}`);
    if (el) el.classList.toggle('pressed', on);
    input[name] = pedalValue(on);
  };

  for (const btn of root.querySelectorAll('.pedal')) {
    const name = btn.dataset.pedal;
    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      btn.setPointerCapture(e.pointerId);
      setPressed(name, true);
    });
    const release = (e) => { setPressed(name, false); try { btn.releasePointerCapture(e.pointerId); } catch (err) {} };
    btn.addEventListener('pointerup', release);
    btn.addEventListener('pointercancel', release);
    btn.addEventListener('pointerleave', (e) => { if (e.buttons === 0) setPressed(name, false); });
    btn.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  let dragging = false, lastAngle = 0, dragStartSteer = 0, pointerId = null;

  const onDown = (e) => {
    e.preventDefault();
    const rect = wheelBox.getBoundingClientRect();
    const cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2;
    lastAngle = steerFromPointer(cx, cy, e.clientX, e.clientY);
    dragStartSteer = input.steer;
    dragging = true;
    pointerId = e.pointerId;
    wheelBox.setPointerCapture?.(e.pointerId);
  };
  const onMove = (e) => {
    if (!dragging) return;
    const rect = wheelBox.getBoundingClientRect();
    const cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2;
    const a = steerFromPointer(cx, cy, e.clientX, e.clientY);
    const d = shortestDelta(lastAngle, a);
    lastAngle = a;
    input.steer = clampSteer(dragStartSteer + d / MAX_DRAG_RAD);
    dragStartSteer = input.steer;
  };
  const onUp = () => {
    if (!dragging) return;
    dragging = false;
    try { wheelBox.releasePointerCapture(pointerId); } catch (e) {}
  };
  wheelBox.addEventListener('pointerdown', onDown);
  wheelBox.addEventListener('pointermove', onMove);
  wheelBox.addEventListener('pointerup', onUp);
  wheelBox.addEventListener('pointercancel', onUp);
  wheelBox.addEventListener('contextmenu', (e) => e.preventDefault());

  return {
    input,
    element: root,
    /** плавный возврат руля в центр, когда его отпустили */
    update(dt) {
      if (!dragging && input.steer !== 0) {
        const k = Math.max(0, 1 - RETURN_RATE * dt);
        input.steer = Math.abs(input.steer * k) < 0.01 ? 0 : input.steer * k;
      }
      // руль крутится по часовой стрелке при повороте вправо (положительный uiSteer)
      wheel.setAttribute('transform', `rotate(${steerWheelAngle(input.steer).toFixed(1)})`);
    },
    setVisible(on) { root.style.display = on ? '' : 'none'; },
    /** сброс при выходе из вождения */
    reset() { setPressed('gas', false); setPressed('brake', false); input.steer = 0; },
    destroy() { root.remove(); style.remove(); },
  };
}
