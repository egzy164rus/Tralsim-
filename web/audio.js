/* Звук: тяговый двигатель троллейбуса, дождь/ветер и глухой стук при ударе.
   Всё синтезируется в WebAudio (никаких файлов — удобно для PWA и офлайна).
   Контекст создаётся только после действия пользователя, иначе браузер его блокирует. */

export function createAudio() {
  const A = {
    ctx: null,
    master: null,
    muted: false,
    started: false,
    weather: 'none',
    nodes: {},
  };

  const now = () => A.ctx.currentTime;

  function noiseBuffer(seconds = 2) {
    const sr = A.ctx.sampleRate;
    const buf = A.ctx.createBuffer(1, Math.floor(sr * seconds), sr);
    const d = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < d.length; i++) {
      const w = Math.random() * 2 - 1;
      last = (last + 0.02 * w) / 1.02;        // чуть «коричневый» шум — мягче на слух
      d[i] = last * 3.5 + w * 0.35;
    }
    return buf;
  }

  /* Запуск: вызывать из обработчика клика/клавиши. Повторные вызовы безопасны. */
  A.start = function () {
    if (A.started) {
      if (A.ctx && A.ctx.state === 'suspended') A.ctx.resume();
      return true;
    }
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return false;
    try {
      A.ctx = new Ctx();
    } catch (e) { return false; }
    A.master = A.ctx.createGain();
    A.master.gain.value = A.muted ? 0 : 0.9;
    A.master.connect(A.ctx.destination);

    // ---- тяговый двигатель: пила + квадрат через фильтр, плюс «вой» электроники
    const engineGain = A.ctx.createGain();
    engineGain.gain.value = 0.0;
    const lp = A.ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 420; lp.Q.value = 0.8;
    engineGain.connect(lp); lp.connect(A.master);

    const saw = A.ctx.createOscillator();
    saw.type = 'sawtooth'; saw.frequency.value = 58;
    const sawG = A.ctx.createGain(); sawG.gain.value = 0.55;
    saw.connect(sawG); sawG.connect(engineGain); saw.start();

    const sq = A.ctx.createOscillator();
    sq.type = 'square'; sq.frequency.value = 29;
    const sqG = A.ctx.createGain(); sqG.gain.value = 0.35;
    sq.connect(sqG); sqG.connect(engineGain); sq.start();

    // вой инвертора — характерный звук троллейбуса
    const whine = A.ctx.createOscillator();
    whine.type = 'sine'; whine.frequency.value = 320;
    const whineG = A.ctx.createGain(); whineG.gain.value = 0.0;
    whine.connect(whineG); whineG.connect(A.master); whine.start();

    // ---- шум: дождь и ветер (один буфер, разные фильтры и громкости)
    const nbuf = noiseBuffer(2);
    const rainSrc = A.ctx.createBufferSource();
    rainSrc.buffer = nbuf; rainSrc.loop = true;
    const rainBp = A.ctx.createBiquadFilter();
    rainBp.type = 'bandpass'; rainBp.frequency.value = 2600; rainBp.Q.value = 0.6;
    const rainG = A.ctx.createGain(); rainG.gain.value = 0;
    rainSrc.connect(rainBp); rainBp.connect(rainG); rainG.connect(A.master); rainSrc.start();

    const windSrc = A.ctx.createBufferSource();
    windSrc.buffer = nbuf; windSrc.loop = true;
    const windLp = A.ctx.createBiquadFilter();
    windLp.type = 'lowpass'; windLp.frequency.value = 520;
    const windG = A.ctx.createGain(); windG.gain.value = 0;
    windSrc.connect(windLp); windLp.connect(windG); windG.connect(A.master); windSrc.start();

    // шипение пневматики при торможении
    const airSrc = A.ctx.createBufferSource();
    airSrc.buffer = nbuf; airSrc.loop = true;
    const airBp = A.ctx.createBiquadFilter();
    airBp.type = 'bandpass'; airBp.frequency.value = 3800; airBp.Q.value = 1.2;
    const airG = A.ctx.createGain(); airG.gain.value = 0;
    airSrc.connect(airBp); airBp.connect(airG); airG.connect(A.master); airSrc.start();

    // медленное «дыхание» ветра
    const lfo = A.ctx.createOscillator();
    lfo.type = 'sine'; lfo.frequency.value = 0.09;
    const lfoG = A.ctx.createGain(); lfoG.gain.value = 0.35;
    lfo.connect(lfoG); lfoG.connect(windG.gain); lfo.start();

    A.nodes = { engineGain, lp, saw, sq, whine, whineG, rainG, windG, rainBp, windLp, airG, airBp };
    A.started = true;
    A.setAmbience(A.weather);
    return true;
  };

  /* Скорость троллейбуса, м/с (0 — стоит). Двигатель включается только в движении. */
  A.setSpeed = function (v, running) {
    if (!A.started) return;
    const n = A.nodes;
    const t = now();
    const sp = Math.min(Math.abs(v), 22) / 22;              // 0…1
    const freq = 46 + sp * 78;
    n.saw.frequency.setTargetAtTime(freq, t, 0.12);
    n.sq.frequency.setTargetAtTime(freq / 2, t, 0.12);
    n.lp.frequency.setTargetAtTime(300 + sp * 900, t, 0.15);
    n.whine.frequency.setTargetAtTime(240 + sp * 780, t, 0.10);
    const on = running ? 1 : 0;
    n.engineGain.gain.setTargetAtTime(on * (0.10 + sp * 0.22), t, 0.10);
    n.whineG.gain.setTargetAtTime(on * (0.008 + sp * 0.05), t, 0.10);
  };

  /* Торможение: короткое шипение воздуха, пока педаль нажата. */
  A.setBrake = function (on) {
    if (!A.started) return;
    A.nodes.airG.gain.setTargetAtTime(on ? 0.09 : 0.0, now(), on ? 0.05 : 0.25);
  };

  /* Погода: 'rain' | 'snow' | 'none' */
  A.setAmbience = function (w) {
    A.weather = w;
    if (!A.started) return;
    const t = now();
    const rain = w === 'rain' ? 0.16 : 0;
    const wind = w === 'snow' ? 0.10 : w === 'rain' ? 0.05 : 0.02;
    A.nodes.rainG.gain.setTargetAtTime(rain, t, 0.6);
    A.nodes.windG.gain.setTargetAtTime(wind, t, 0.9);
    A.nodes.rainBp.frequency.setTargetAtTime(w === 'snow' ? 1400 : 2600, t, 0.5);
    A.nodes.windLp.frequency.setTargetAtTime(w === 'snow' ? 420 : 620, t, 0.5);
  };

  /* Глухой удар при столкновении с препятствием. */
  A.thud = function (strength = 1) {
    if (!A.started) return;
    const t = now();
    const src = A.ctx.createBufferSource();
    src.buffer = noiseBuffer(0.35);
    const lp = A.ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 220;
    const g = A.ctx.createGain();
    const peak = Math.min(0.55, 0.18 + 0.3 * strength);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.32);
    src.connect(lp); lp.connect(g); g.connect(A.master);
    src.start(t); src.stop(t + 0.34);
  };


  /* Двухтональный сигнал остановки: «дзынь-дон» при подъезде/закрытии дверей. */
  A.chime = function (kind = 'stop') {
    if (!A.started) return;
    const t = now();
    const pairs = kind === 'doors' ? [880, 660] : kind === 'finish' ? [660, 990] : [740, 587];
    pairs.forEach((f, i) => {
      const o = A.ctx.createOscillator();
      const g = A.ctx.createGain();
      o.type = 'sine';
      o.frequency.setValueAtTime(f, t + i * 0.18);
      g.gain.setValueAtTime(0.0001, t + i * 0.18);
      g.gain.exponentialRampToValueAtTime(0.16, t + i * 0.18 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.18 + 0.42);
      o.connect(g); g.connect(A.master);
      o.start(t + i * 0.18); o.stop(t + i * 0.18 + 0.44);
    });
  };

  /* Токоприёмники потеряли провод: короткий тревожный сигнал. */
  A.wireAlarm = function () {
    if (!A.started) return;
    const t = now();
    const o = A.ctx.createOscillator();
    const g = A.ctx.createGain();
    o.type = 'square';
    o.frequency.setValueAtTime(520, t);
    o.frequency.exponentialRampToValueAtTime(240, t + 0.5);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.08, t + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.55);
    o.connect(g); g.connect(A.master);
    o.start(t); o.stop(t + 0.56);
  };

  A.setMuted = function (m) {
    A.muted = !!m;
    if (A.master) A.master.gain.setTargetAtTime(A.muted ? 0 : 0.9, now(), 0.05);
    return A.muted;
  };
  A.toggleMuted = function () { return A.setMuted(!A.muted); };
  A.isStarted = () => A.started;

  A.dispose = function () {
    try {
      for (const k of ['saw', 'sq', 'whine']) A.nodes[k] && A.nodes[k].stop();
      if (A.ctx) A.ctx.close();
    } catch (e) { /* уже закрыт */ }
    A.started = false;
    A.ctx = null;
  };

  return A;
}
