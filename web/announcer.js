/* Объявления остановок: текст + озвучка (Web Speech API, без файлов и сети).
 *
 * Если в браузере нет русского голоса — остаётся текст в HUD и сигнал (chime).
 * Логика текста отделена от речи: speech-движок передаётся снаружи, поэтому
 * модуль проверяется в Node с заглушкой.
 */

const QUOTES = ['«', '»'];

export function announceText(kind, data = {}) {
  const name = (data.name || '').trim();
  const ref = data.ref ? `№${data.ref}` : '';
  switch (kind) {
    case 'arrive':
      return name ? `Остановка ${QUOTES[0]}${name}${QUOTES[1]}. Двери открываются.` : 'Остановка. Двери открываются.';
    case 'depart':
      return name ? `Двери закрываются. Следующая остановка — ${name}.` : 'Двери закрываются.';
    case 'next':
      return name ? `Следующая остановка — ${name}.` : '';
    case 'offroute':
      return 'Вы отклонились от маршрута. Вернитесь на линию.';
    case 'wire':
      return 'Потеря контакта с проводом. Тяга отключена.';
    case 'finish':
      return `Конечная остановка. Маршрут ${ref} пройден.`;
    case 'start':
      return `Маршрут ${ref}. ${name ? 'Следуйте до остановки ' + QUOTES[0] + name + QUOTES[1] + '.' : 'В путь.'}`;
    default:
      return '';
  }
}

/** Озвучка: Web Speech API, русский голос, если он есть в системе. */
export function createSpeech(win = (typeof window !== 'undefined' ? window : null), opts = {}) {
  const synth = win && win.speechSynthesis;
  const say = { enabled: !!synth, rate: opts.rate || 1.0, volume: opts.volume || 0.9, voice: null, spoken: [] };
  if (!synth) return say;

  const pickVoice = () => {
    try {
      const voices = synth.getVoices() || [];
      const ru = voices.filter(v => /^ru/i.test(v.lang || ''));
      // предпочитаем локальный голос: он работает без сети
      say.voice = ru.find(v => v.localService) || ru[0] || null;
    } catch (e) { say.voice = null; }
  };
  pickVoice();
  if (typeof synth.addEventListener === 'function') synth.addEventListener('voiceschanged', pickVoice);

  say.speak = (text, { interrupt = true } = {}) => {
    if (!synth || !text) return false;
    try {
      if (interrupt) synth.cancel();
      const u = new win.SpeechSynthesisUtterance(text);
      u.lang = 'ru-RU';
      u.rate = say.rate;
      u.volume = say.volume;
      if (say.voice) u.voice = say.voice;
      synth.speak(u);
      say.spoken.push(text);
      if (say.spoken.length > 20) say.spoken.shift();
      return true;
    } catch (e) { return false; }
  };
  say.cancel = () => { try { synth.cancel(); } catch (e) {} };
  say.hasRussian = () => !!(say.voice && /^ru/i.test(say.voice.lang || ''));
  return say;
}

/** Объявления по событиям рейса: текст + сигнал + (если есть) речь. */
export function createAnnouncer({ speech = null, chime = null, onText = null } = {}) {
  const state = { lastKind: null, enabled: true, log: [] };

  function emit(kind, data = {}) {
    if (!state.enabled) return '';
    const text = announceText(kind, data);
    if (!text) return '';
    state.lastKind = kind;
    state.log.push({ kind, text });
    if (state.log.length > 40) state.log.shift();
    if (onText) onText(text, kind);
    if (speech && speech.speak) speech.speak(text);
    if (chime) {
      if (kind === 'arrive') chime('stop');
      else if (kind === 'depart') chime('doors');
      else if (kind === 'finish') chime('finish');
      else if (kind === 'offroute' || kind === 'wire') chime('alarm');
    }
    return text;
  }

  return { state, emit, on: () => { state.enabled = true; }, off: () => { state.enabled = false; } };
}
