// Voice input (T-041, D-025): a 🎤 button next to a text field of the app (a
// note, a question, a next question). Speech becomes text through the Web
// Speech API (`SpeechRecognition`, `bg-BG`, interim results shown live in grey);
// the final text goes into the field at the cursor, where it can be edited
// before it is saved / sent. No audio is kept by the app.
//
// - Only in the app: the lesson frame has no `allow="microphone"` and the
//   lesson responses carry `Permissions-Policy: microphone=()` (sw.js). The
//   lesson never gets the text: nothing here posts to it; the text goes only
//   into the app's field (as if typed, with an `input` event).
// - The guard of the field (T018-D2 / T070 lrn:keys): a press on 🎤 does not
//   take the focus from the field (pointerdown / mousedown default prevented),
//   so the field keeps its guard while the user speaks; after a keyboard press
//   on 🎤 the field gets the focus back with the first text.
// - Without the API, or offline (Chrome's recognition needs the network), the
//   button is hidden: the dictation of the keyboard (Gboard / Samsung 🎤) stays.
// - A second press stops. "Слуша…" is shown (aria-pressed, a status line for
//   screen readers). Errors are in Bulgarian.
// - T-078: no word is lost. Whatever ends the recognition (the screen turns
//   off / the screen saver, the page is hidden, frozen or unloaded, an error,
//   the browser ending it after a pause), the interim (grey) text still heard
//   goes into the field as final, with an `input` event (the note / the
//   question draft is kept by its screen at once). After the screen came back
//   the field shows it all with the cursor at the end, and the status line says
//   the dictation stopped. While 🎤 listens the screen is kept on (wake-lock.js).
import { h } from './dom.js';
import { holdWake, releaseWake } from './wake-lock.js';

export const VOICE_LANG = 'bg-BG';

/** The SpeechRecognition class of this browser, or null. */
export function recognitionClass() {
  return globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition || null;
}
/** Can a 🎤 be offered now (the API is there and the device is online)? */
export function voiceAvailable() {
  return Boolean(recognitionClass()) && navigator.onLine !== false;
}

/** The message of a recognition error (null: say nothing). `hide`: the button goes. */
export function voiceError(code) {
  switch (code) {
    case 'not-allowed':
    case 'service-not-allowed':
      return { text: 'Няма разрешение за микрофона. Разреши микрофона за приложението в настройките на Chrome (иконата до адреса → Разрешения) и опитай пак.' };
    case 'network':
      return { text: 'Няма връзка с мрежата: гласовото въвеждане не работи без интернет. Ползвай диктовката на клавиатурата.', hide: true };
    case 'no-speech':
      return { text: 'Нищо не се чу. Натисни 🎤 и говори.' };
    case 'audio-capture':
      return { text: 'Микрофонът не е достъпен (няма микрофон, ползва се от друго приложение или още се освобождава). Натисни 🎤 пак след секунда.' };
    case 'language-not-supported':
      return { text: 'Гласовото въвеждане на български не се поддържа тук. Ползвай диктовката на клавиатурата.', hide: true };
    case 'aborted':
      return null;
    default:
      return { text: 'Гласовото въвеждане не сработи. Опитай пак.' };
  }
}

export const SCREEN_OFF_TEXT = 'Диктовката спря, когато екранът се изключи. Натисни 🎤, за да продължиш.';
const LISTEN_TEXT = 'Слуша… Говори; натисни 🎤 пак, за да спреш.';
// T-078: every end says what happened (no "dead" 🎤).
export const PAUSE_TEXT = 'Диктовката спря (пауза). Натисни 🎤, за да говориш пак.';
export const PAUSE_TEXT_GOT = 'Диктовката спря след пауза; текстът е в полето. Натисни 🎤, за да продължиш.';
export const NOT_READY_TEXT = 'Микрофонът още не е готов. Натисни 🎤 пак след секунда.';
export const TAKEN_TEXT = 'Диктовката беше прекъсната (микрофонът е зает). Натисни 🎤 пак.';
const EARLY_END_MS = 1500; // an end this soon after the start, with nothing heard: Chrome was not ready
const RETRY_MS = 500;

const live = new Set(); // the open voice inputs (a page listens to one at a time)
const all = new Set(); // every voice input not destroyed (the cursor after the screen came back)

/** Stop every voice input of the page (a panel closes, the screen goes). */
export function stopAllVoice() {
  for (const v of [...live]) v.stop();
}
/**
 * T-078: the page is hidden / frozen / unloaded: every listening 🎤 puts its
 * interim text into its field (as final) and stops now. Synchronous: a screen
 * that keeps its field on the same event (notes-strip.js) calls it first.
 */
export function suspendAllVoice() {
  for (const v of [...live]) v.suspend();
}
if (typeof document !== 'undefined') {
  // Capture listeners on the target run before the plain ones: the text is in
  // the field before the screens keep their fields on the same event.
  const onHide = () => { if (document.visibilityState === 'hidden') suspendAllVoice(); };
  document.addEventListener('visibilitychange', onHide, true);
  document.addEventListener('freeze', suspendAllVoice, true);
  window.addEventListener('pagehide', suspendAllVoice, true);
  window.addEventListener('beforeunload', suspendAllVoice, true);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden') for (const v of [...all]) v.back();
  });
}

/**
 * A 🎤 for `field` (a textarea of the app).
 * @param {{ field: HTMLTextAreaElement, label?: string }} opts
 * @returns {{ element: HTMLElement, button: HTMLButtonElement, readonly listening: boolean, stop: () => void, cancel: () => void, destroy: () => void }}
 */
export function createVoiceInput({ field, label = 'Гласово въвеждане' }) {
  const button = h('button', {
    type: 'button', class: 'button voice__button', 'data-action': 'voice', 'aria-pressed': 'false',
    'aria-label': label, title: label,
  }, h('span', { 'aria-hidden': 'true', text: '🎤' }));
  const interim = h('p', { class: 'voice__interim', 'data-field': 'voice-interim', 'aria-hidden': 'true', hidden: true });
  const status = h('p', { class: 'voice__status', 'data-field': 'voice-status', role: 'status', 'aria-live': 'polite' });
  const element = h('div', { class: 'voice', 'data-field': 'voice' }, button, status, interim);

  let rec = null;
  let listening = false;
  let destroyed = false;
  let at = null; // [start, end] where the next final text goes
  let gotText = false;
  let failed = null;
  let cancelled = false; // cancel(): the text was sent / dropped — say nothing after it
  let heard = ''; // the interim text heard last (not final yet)
  let screenOff = false; // T-078: stopped because the page was hidden (the message stays)

  const show = () => {
    const ok = !destroyed && voiceAvailable() && !element.dataset.unsupported;
    element.hidden = !ok;
    if (!ok && listening) stop();
  };
  const paint = () => {
    // T-078: while it is stopping the 🎤 shows idle (or on again, when pressed again meanwhile).
    const on = stopping ? restart : listening;
    button.setAttribute('aria-pressed', String(on));
    button.classList.toggle('voice__button--on', on);
    const name = on ? 'Спри гласовото въвеждане' : label;
    button.setAttribute('aria-label', name);
    button.title = name;
    element.dataset.state = stopping ? (restart ? 'restarting' : 'stopping') : listening ? 'listening' : 'idle';
  };

  /** Put `text` into the field at the cursor (a space before it when needed), as typing would. */
  const insert = (text, { focus = true } = {}) => {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    if (!t || !field.isConnected) return;
    const focused = document.activeElement === field;
    let [start, end] = focused || !at ? [field.selectionStart ?? field.value.length, field.selectionEnd ?? field.value.length] : at;
    start = Math.min(start, field.value.length);
    end = Math.min(Math.max(end, start), field.value.length);
    const before = field.value.slice(0, start);
    const after = field.value.slice(end);
    const piece = `${before && !/\s$/.test(before) ? ' ' : ''}${t}${after && !/^\s/.test(after) ? ' ' : ''}`;
    const room = field.maxLength > 0 ? field.maxLength - (field.value.length - (end - start)) : Infinity;
    if (room <= 0) return;
    const put = piece.slice(0, room);
    if (!focused && focus) field.focus({ preventScroll: true });
    field.setRangeText(put, start, end, 'end');
    at = [field.selectionStart, field.selectionEnd];
    gotText = true;
    field.dispatchEvent(new Event('input', { bubbles: true }));
  };

  const onResult = (event) => {
    if (destroyed || !field.isConnected) { stop(); return; }
    let pending = '';
    const results = event.results;
    for (let i = event.resultIndex ?? 0; i < results.length; i++) {
      const r = results[i];
      const text = r?.[0]?.transcript || '';
      if (r?.isFinal) insert(text);
      else pending += text;
    }
    heard = pending.trim();
    interim.textContent = heard;
    interim.hidden = !interim.textContent;
  };
  /** T-078: the interim text goes into the field as final (the recognition ends without it). */
  const commitHeard = ({ focus = false } = {}) => {
    const t = heard;
    heard = '';
    interim.textContent = '';
    interim.hidden = true;
    if (t && !destroyed) insert(t, { focus });
  };
  /** The recognition is over (its end, a suspend): the 🎤 is idle, the screen may turn off. */
  const over = () => {
    listening = false;
    live.delete(api);
    releaseWake('voice');
    paint();
  };

  // T-078 (no "dead" press): the states of a recognition the user cannot see.
  let stopping = false; // stop() asked, the end (onend) not here yet: the 🎤 already shows idle
  let restart = false; // pressed again while stopping: listens again at the end
  let userStopped = false; // the end comes from the user's stop (not from the browser)
  let startedAt = 0;
  let retried = false; // one quiet retry of a start that ended at once
  let retryTimer = 0;

  function start() {
    if (!recognitionClass() || destroyed) return;
    if (stopping) { // the end is coming: listen again then (a second press while stopping: no)
      restart = !restart;
      status.textContent = restart ? LISTEN_TEXT : 'Спира…';
      paint();
      return;
    }
    if (listening) return;
    stopAllVoice(); // one at a time
    failed = null;
    cancelled = false;
    screenOff = false;
    heard = '';
    gotText = false;
    retried = false;
    at = [field.selectionStart ?? field.value.length, field.selectionEnd ?? field.value.length];
    if (!begin()) return;
    listening = true;
    live.add(api);
    holdWake('voice'); // T-078: the screen stays on while 🎤 listens
    status.textContent = LISTEN_TEXT;
    paint();
  }
  /** A new recognizer for this field (also a quiet retry). False: it did not start. */
  function begin() {
    const Rec = recognitionClass();
    let abortedErr = false;
    try {
      rec = new Rec();
      rec.lang = VOICE_LANG;
      rec.interimResults = true;
      rec.continuous = true;
      rec.maxAlternatives = 1;
      rec.onresult = onResult;
      rec.onerror = (e) => {
        const code = e?.error || 'error';
        const msg = voiceError(code);
        // T042-D1: "aborted" (abort(), or the system took the microphone) is an
        // end, not a failure: onend then clears "Слуша…" (or says "Готово…").
        if (code === 'aborted') abortedErr = true;
        failed = msg ? code : null;
        if (msg) status.textContent = msg.text;
        if (msg?.hide) { element.dataset.unsupported = failed; show(); }
      };
      const me = rec;
      rec.onend = () => {
        if (rec !== me && rec !== null) return; // an old recognition (suspended) ends after a new one began
        rec = null;
        // T-078: ended by the browser / an error / the page hidden: what was heard stays.
        if (!cancelled) commitHeard();
        else { heard = ''; interim.textContent = ''; interim.hidden = true; }
        if (listening && document.visibilityState === 'hidden') screenOff = true;
        const byUser = userStopped || stopping;
        const again = restart && !cancelled && !screenOff && !destroyed;
        stopping = false;
        restart = false;
        userStopped = false;
        // T-078: a start that ended at once, by itself, with nothing heard (Chrome
        // has not let the microphone go yet — after another field, a stop just
        // before, the screen back on): one quiet retry; then a clear message.
        const atOnce = !byUser && !cancelled && !screenOff && !destroyed && !failed && !gotText
          && performance.now() - startedAt < EARLY_END_MS && document.visibilityState !== 'hidden';
        if (atOnce && !retried) {
          retried = true;
          clearTimeout(retryTimer);
          retryTimer = setTimeout(() => {
            if (destroyed || !listening || rec) return;
            if (!begin()) { over(); status.textContent = NOT_READY_TEXT; }
          }, RETRY_MS);
          return;
        }
        over();
        if (cancelled) status.textContent = '';
        else if (screenOff) status.textContent = SCREEN_OFF_TEXT;
        else if (failed) { /* the message of the error stays */ }
        else if (byUser) status.textContent = gotText ? 'Готово: провери текста преди запис.' : '';
        else if (atOnce) status.textContent = NOT_READY_TEXT;
        else if (abortedErr && !gotText) status.textContent = TAKEN_TEXT;
        else status.textContent = gotText ? PAUSE_TEXT_GOT : PAUSE_TEXT;
        if (again) start();
      };
      startedAt = performance.now();
      rec.start();
      return true;
    } catch (err) {
      console.warn('EasyLRN: voice input did not start:', err?.name || err);
      rec = null;
      status.textContent = 'Гласовото въвеждане не сработи. Опитай пак.';
      return false;
    }
  }
  function stop() {
    if (!rec) {
      clearTimeout(retryTimer);
      if (listening) { over(); status.textContent = gotText ? 'Готово: провери текста преди запис.' : ''; }
      listening = false;
      paint();
      return;
    }
    // T-078: idle at once (the end may take a while in Chrome); a press now listens again at the end.
    userStopped = true;
    stopping = true;
    restart = false;
    if (!failed) status.textContent = 'Спира…';
    paint();
    try { rec.stop(); } catch { /* already stopped */ }
  }
  /** Stop now and drop what was not final yet (the field is sent / emptied). */
  function cancel() {
    clearTimeout(retryTimer);
    restart = false;
    if (!rec) { if (listening) { over(); status.textContent = ''; } return; }
    cancelled = true;
    heard = '';
    status.textContent = '';
    rec.onresult = null;
    try { rec.abort(); } catch { /* already stopped */ }
  }
  /**
   * T-078: the page is hidden: what was heard goes into the field now (as
   * final), the recognition is aborted (a late final of the same words would
   * come twice) and the 🎤 is idle at once (no timer may run before the page
   * is frozen). The status says why.
   */
  function suspend() {
    clearTimeout(retryTimer);
    if (!listening) return;
    if (!rec) { screenOff = true; stopping = false; restart = false; status.textContent = SCREEN_OFF_TEXT; over(); return; }
    const r = rec;
    commitHeard();
    screenOff = true;
    stopping = false;
    restart = false;
    r.onresult = null;
    r.onerror = null;
    rec = null;
    status.textContent = SCREEN_OFF_TEXT;
    over();
    try { r.abort(); } catch { /* already stopped */ }
  }
  /** T-078: the page is visible again after a suspend: the cursor at the end of the field. */
  function back() {
    if (!screenOff || listening || !field.isConnected) return;
    const end = field.value.length;
    try { field.setSelectionRange(end, end); } catch { /* not a text field */ }
    at = [end, end];
    if (status.textContent !== SCREEN_OFF_TEXT) status.textContent = SCREEN_OFF_TEXT;
  }

  // The field keeps the focus (and its guard) at a press on 🎤.
  const keep = (e) => { if (e.isTrusted && e.cancelable) e.preventDefault(); };
  button.addEventListener('pointerdown', keep);
  button.addEventListener('mousedown', keep);
  button.addEventListener('click', () => { if (listening && !stopping) stop(); else start(); });
  const onLine = () => show();
  window.addEventListener('online', onLine);
  window.addEventListener('offline', onLine);

  const api = {
    element,
    button,
    get listening() { return listening; },
    stop,
    cancel,
    suspend,
    back,
    destroy() {
      if (destroyed) return;
      // T-078: a panel closing while 🎤 listens keeps what was heard (the field is saved after this).
      if (rec && listening) commitHeard();
      destroyed = true;
      clearTimeout(retryTimer);
      stopping = false;
      restart = false;
      if (rec) { rec.onresult = null; try { rec.abort(); } catch { /* gone */ } }
      live.delete(api);
      all.delete(api);
      if (listening) { listening = false; releaseWake('voice'); }
      window.removeEventListener('online', onLine);
      window.removeEventListener('offline', onLine);
    },
  };
  all.add(api);
  paint();
  show();
  return api;
}
