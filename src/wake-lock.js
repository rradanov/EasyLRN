// The screen stays on (T-078): the Screen Wake Lock API
// (`navigator.wakeLock.request('screen')`).
//
// - Always while 🎤 listens (voice.js holds 'voice'), without a setting: the
//   tablet's screen saver would otherwise end the dictation.
// - The setting "Не изключвай екрана" (Настройки → Четене, `settings.screenAwake`):
//   'off' (the default) | 'lesson' (while a lesson is open, reader.js) |
//   'app' (while the app is open).
// - The browser drops the lock when the page is hidden: it is asked for again
//   at `visibilitychange` → visible while it is still wanted. It is let go as
//   soon as nothing wants it (the lesson closes, the dictation stops).
// - No API, or the device refuses (battery saver, a policy): nothing breaks —
//   the dictation works without it; the settings say why (`wakeLockState`).
export const SCREEN_AWAKE = Object.freeze(['off', 'lesson', 'app']);
export const checkScreenAwake = (value) => (SCREEN_AWAKE.includes(value) ? value : 'off');

const api = () => {
  const w = typeof navigator !== 'undefined' ? navigator.wakeLock : null;
  return w && typeof w.request === 'function' ? w : null;
};
/** Can this browser keep the screen on at all? */
export const wakeLockSupported = () => Boolean(api());

let setting = 'off';
let lessonsOpen = 0; // lesson screens alive (a new one may be made before the old one goes)
const holds = new Set(); // reasons of the app itself ('voice')
let sentinel = null;
let requesting = false;
let last = { ok: true, reason: null }; // the last request: reason null | 'refused' | 'unsupported'

const visible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden';
const wanted = () => holds.size > 0 || setting === 'app' || (setting === 'lesson' && lessonsOpen > 0);

/** { supported, active, wanted, ok, reason } — for the settings and the tests. */
export function wakeLockState() {
  return { supported: wakeLockSupported(), active: Boolean(sentinel), wanted: wanted(), ...last };
}
const emit = () => {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('easylrn:wakelock', { detail: wakeLockState() }));
};

/** Ask for the lock / let it go, as it is wanted now. Never throws. */
function sync() {
  const w = api();
  if (wanted() && visible()) {
    if (sentinel || requesting) return;
    if (!w) { last = { ok: false, reason: 'unsupported' }; emit(); return; }
    requesting = true;
    let asked;
    try { asked = Promise.resolve(w.request('screen')); } catch (err) { asked = Promise.reject(err); }
    asked.then((s) => {
      requesting = false;
      if (!s) throw new Error('no sentinel');
      sentinel = s;
      last = { ok: true, reason: null };
      // Released by the system (the page hidden, battery saver): asked again at the next visible.
      s.addEventListener?.('release', () => { if (sentinel === s) { sentinel = null; emit(); } });
      if (!wanted() || !visible()) { release(); return; }
      emit();
    }).catch((err) => {
      requesting = false;
      console.info('Screen wake lock not taken:', err?.name || err);
      last = { ok: false, reason: 'refused' };
      emit();
    });
  } else if (sentinel) {
    release();
  }
}
function release() {
  const s = sentinel;
  sentinel = null;
  if (s) { try { Promise.resolve(s.release()).catch(() => {}); } catch { /* gone */ } }
  emit();
}

/** The app itself wants the screen on (`reason`: 'voice'). */
export function holdWake(reason) { holds.add(reason); sync(); }
/** …and does not any more. */
export function releaseWake(reason) { holds.delete(reason); sync(); }
/** The setting (main.js, at start and at every change). */
export function setScreenAwake(value) { setting = checkScreenAwake(value); sync(); }
/** A lesson screen opens (reader.js); returns its close() (once). */
export function lessonOpened() {
  lessonsOpen++;
  sync();
  let open = true;
  return () => { if (!open) return; open = false; lessonsOpen--; sync(); };
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => { if (visible()) sync(); });
}
