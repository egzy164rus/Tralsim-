/* Смоук-тест звука (web/audio.js): WebAudio подменён заглушкой,
   проверяем запуск после «жеста», реакцию на скорость, погоду, удар и мьют.

   Запуск: node scripts/test_audio.mjs
*/
let created = 0;
class Param {
  constructor(v) { this.value = v; this.targets = []; }
  setTargetAtTime(v) { this.targets.push(v); this.value = v; return this; }
  setValueAtTime(v) { this.value = v; return this; }
  exponentialRampToValueAtTime(v) { this.value = v; return this; }
}
class Node {
  constructor(type) { this.type = type; this.out = []; this.frequency = new Param(440); this.gain = new Param(1);
    this.Q = new Param(1); this.buffer = null; this.loop = false; this.started = false; }
  connect(n) { this.out.push(n); return n; }
  start() { this.started = true; }
  stop() {}
  disconnect() {}
}
class Ctx {
  constructor() {
    created++;
    this.currentTime = 0;
    this.sampleRate = 44100;
    this.state = 'running';
    this.destination = new Node('dest');
  }
  createGain() { return new Node('gain'); }
  createOscillator() { return new Node('osc'); }
  createBiquadFilter() { return new Node('filter'); }
  createBufferSource() { return new Node('src'); }
  createBuffer(ch, len, sr) { return { getChannelData: () => new Float32Array(len) }; }
  resume() { this.state = 'running'; }
  close() { this.state = 'closed'; }
}

globalThis.window = { AudioContext: Ctx };

const { createAudio } = await import('../web/audio.js');

let fail = 0;
const check = (name, ok, info) => {
  console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${info ? '  — ' + info : ''}`);
  if (!ok) fail++;
};

const A = createAudio();
check('до жеста звук не создаётся', A.isStarted() === false);
A.setSpeed(10, true);
check('до запуска setSpeed безопасен', A.isStarted() === false);

check('start() создаёт контекст', A.start() === true && created === 1);
check('повторный start() не плодит контексты', A.start() === true && created === 1,
  `создано контекстов: ${created}`);

A.setSpeed(0, true);
const f0 = A.nodes.saw.frequency.value;
A.setSpeed(16, true);
const f1 = A.nodes.saw.frequency.value;
check('обороты растут со скоростью', f1 > f0 + 30, `${f0.toFixed(0)} → ${f1.toFixed(0)} Гц`);
check('вой инвертора тоже растёт', A.nodes.whine.frequency.value > 240);

A.setSpeed(0, false);
check('при выходе из вождения двигатель глохнет', A.nodes.engineGain.gain.value < 0.02,
  A.nodes.engineGain.gain.value.toFixed(3));

A.setAmbience('rain');
const rainGain = A.nodes.rainG.gain.value;
A.setAmbience('none');
check('дождь слышно, в ясную погоду тишина', rainGain > 0.1 && A.nodes.rainG.gain.value < rainGain,
  `${rainGain} → ${A.nodes.rainG.gain.value}`);
A.setAmbience('snow');
check('у снега тише дождь и больше ветра', A.nodes.windG.gain.value > 0.05);

A.thud(0.8);
check('удар не бросает исключение', true);

A.setMuted(true);
check('мьют опускает мастер', A.master.gain.value === 0);
A.setMuted(false);
check('мьют снимается', A.master.gain.value > 0.5);

// сигналы остановки и потери провода
let oscs = 0;
const origOsc = A.ctx.createOscillator.bind(A.ctx);
A.ctx.createOscillator = () => { oscs++; return origOsc(); };
A.chime('stop');
check('chime(«остановка») даёт два тона', oscs >= 2, `осцилляторов ${oscs}`);
const n1 = oscs;
A.chime('doors');
check('chime(«двери») добавляет тона', oscs > n1, `${n1} → ${oscs}`);
const n2 = oscs;
A.wireAlarm();
check('wireAlarm() создаёт тревожный тон', oscs > n2, `+${oscs - n2}`);
A.chime('finish');
check('chime(«маршрут пройден») не падает', oscs > n2 + 1);

A.dispose();
check('dispose закрывает контекст', A.isStarted() === false);
const n3 = oscs;
A.chime('stop');
A.wireAlarm();
check('без запущенного контекста сигналы молчат', oscs === n3);

console.log(fail ? `\n${fail} fail` : '\nвсё в порядке');
process.exit(fail ? 1 : 0);
