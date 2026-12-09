/* PWA: кнопка установки приложения и «скачать офлайн-версию» (прогрев кэша).
   Работает только по http(s): по file:// service worker недоступен. */

const $ = (id) => document.getElementById(id);

export function setupPWA() {
  const state = { deferred: null, swReady: false, warming: false };

  // ---- установка приложения
  addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferred = e;
    const b = $('install');
    if (b) b.style.display = '';
  });
  addEventListener('appinstalled', () => {
    state.deferred = null;
    const b = $('install');
    if (b) { b.style.display = 'none'; b.textContent = 'Установлено'; }
  });

  const inst = $('install');
  if (inst) {
    inst.addEventListener('click', async () => {
      if (!state.deferred) { flashMsg('Установка недоступна: откройте карту по https'); return; }
      state.deferred.prompt();
      try { await state.deferred.userChoice; } catch (e) { /* отменили */ }
      state.deferred = null;
      inst.style.display = 'none';
    });
  }

  function flashMsg(t) {
    const el = $('lmsg');
    if (el) { el.textContent = t; }
    else console.log(t);
  }

  // ---- офлайн-кэш: прогреваем текстуры и данные карты
  const off = $('offline');
  const prog = $('offprog');
  async function warm() {
    if (state.warming) return;
    if (!('caches' in window)) { if (prog) prog.textContent = 'кэш недоступен'; return; }
    if (!navigator.serviceWorker || !navigator.serviceWorker.controller) {
      if (prog) prog.textContent = 'нужен https и перезагрузка';
      return;
    }
    state.warming = true;
    if (off) off.disabled = true;
    let list = [];
    try {
      list = await (await fetch('./tex/list.json')).json();
    } catch (e) { list = []; }
    // прогреваем «Скачать офлайн»: данные карты + рельеф + включённые районы
    let quadFiles = [];
    try {
      const list = await fetch('./quadrants.json').then(r => r.ok ? r.json() : []);
      let on = [];
      try { on = (localStorage.getItem('cm_quadrants') || '').split(','); } catch (e) {}
      quadFiles = list.filter(q => on.includes(q.key || q.file)).map(q => './' + q.file);
    } catch (e) {}
    const urls = ['./map.json', './map_north.json', './terrain.json', './quadrants.json', './routes.json',
      ...quadFiles].concat(list.map((n) => './tex/' + n));
    // модели троллейбуса (~6 МБ) качаем при прогреве: без них режим вождения беднее
    try {
      const mlist = await fetch('./models/models.json').then(r => r.ok ? r.json() : null);
      if (mlist) urls.push(...mlist.models.map(m => './models/' + m.file));
    } catch (e) { /* без моделей тоже работает */ }
    let done = 0;
    for (const url of urls) {
      try {
        const r = await fetch(url, { cache: 'no-cache' });
        if (r.ok) await r.arrayBuffer();          // service worker положит в кэш
      } catch (e) { /* пропускаем сбойный файл */ }
      done++;
      if (prog) prog.textContent = `офлайн: ${done}/${urls.length}`;
      if (done % 8 === 0) await new Promise((r) => setTimeout(r, 0));
    }
    state.warming = false;
    if (off) { off.disabled = false; off.textContent = 'Офлайн готов'; }
    if (prog) prog.textContent = `офлайн-версия скачана (${done} файлов)`;
  }
  if (off) off.addEventListener('click', warm);

  // статус service worker
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.ready.then(() => {
      state.swReady = true;
      if (prog) prog.textContent = 'офлайн-кэш активен';
    }).catch(() => {});
  } else if (off) {
    off.disabled = true;
    if (prog) prog.textContent = 'офлайн — только по https';
  }

  return state;
}
