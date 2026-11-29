// T-078 (developer, 0.19.1): no dictated word is lost when the screen turns off
// (the screen saver), the page is hidden / frozen / reloaded / discarded; the
// screen wake lock (always while 🎤 listens; "Не изключвай екрана" in Настройки).
// - SpeechRecognition is a FAKE class; navigator.wakeLock is a FAKE (granted /
//   refused / missing / released by the system); document.visibilityState is
//   driven by the test (`hide()` / `show()`), like the screen going off and on.
// - A discard is a page closed without beforeunload and a new page of the same
//   context opened at the same address (what Chrome does after a discard).
// NEVER a real request: api.anthropic.com is answered by page.route(); every other
// request leaving localhost is aborted and recorded. FAKE keys only (D-026).
import { test, expect } from '@playwright/test';
import { makeZip, asFile } from '../fixtures/zips.mjs';
import { strToU8 } from '../../vendor/fflate.js';

test.describe.configure({ timeout: 120000 });
test.use({ trace: 'off' });

const KEY = 'sk-ant-api03-FAKE-t078-7878787878-zz';
const API = /^https:\/\/api\.anthropic\.com\//;
const C = 'LRN-T78';

let problems;
let external;
let consoleAll;
test.beforeEach(async ({ page, context }) => {
  problems = [];
  external = [];
  consoleAll = [];
  page.on('console', (m) => { consoleAll.push(m.text()); if (m.type() === 'error' && !/^Failed to load resource/.test(m.text())) problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e}`));
  page.on('dialog', (d) => { problems.push(`dialog: ${d.message()}`); d.dismiss().catch(() => {}); });
  await context.route(/^(https?|wss?):\/\/(?!localhost)/, (route) => { external.push(route.request().url()); return route.abort(); });
});
test.afterEach(() => {
  if (!problems) return;
  expect(problems).toEqual([]);
  expect(external.filter((u) => !API.test(u))).toEqual([]);
  expect(consoleAll.join('\n')).not.toContain('FAKE');
});
const landscapeOnly = (ti, why = 'one orientation is enough') => test.skip(ti.project.name !== 'tablet-landscape', why);

const toBytes = (files) => Object.fromEntries(Object.entries(files).map(([p, v]) => [p, typeof v === 'string' ? strToU8(v) : v]));
const lessonHtml = (title, body) => `<!DOCTYPE html><html lang="bg"><head><meta charset="utf-8"><title>${title}</title></head><body><main><h1>${title}</h1>${body}</main></body></html>`;
const FILL = Array.from({ length: 20 }, (_, i) => `<p>Абзац ${i} за превъртане на урока, текстът е само пълнеж.</p>`).join('');
// A lesson that logs every message it gets (the dictated text must never reach it).
const SPY = `<script>addEventListener('message', (e) => { try { console.log('LM:' + JSON.stringify(e.data)); } catch (err) { /* */ } }, true);
addEventListener('keydown', (e) => console.log('LK:' + e.key), true);</script>`;
const BODY = `<h2>Обхват</h2><p id="p1">Регламентът за киберустойчивост се прилага за продукти с цифрови елементи.</p>
<h2>Задължения</h2><p id="p2">Производителят оценява рисковете през целия жизнен цикъл.</p><p id="p3">Уязвимостите се докладват бързо.</p>${FILL}${SPY}`;
const FILES = {
  'INDEX.md': `# ${C}\n\n## Уроци\n| # | Заглавие |\n|---|---|\n| 0001 | Първи урок |\n`,
  'MISSION.md': '# Мисия\n\nИзмислена мисия за тест.\n',
  'lessons/0001-parvi.html': lessonHtml('Първи урок', BODY),
};

/**
 * The fake SpeechRecognition (top window only). window.__voice: { made, last, lang… };
 * __say(text, final) emits a result, __fail(code) an error (then the end), __end() the end.
 */
function fakeSpeech({ api = true } = {}) {
  return (opts) => {
    if (window.top !== window) return;
    delete window.SpeechRecognition;
    delete window.webkitSpeechRecognition;
    window.__voice = { made: 0, started: 0, stopped: 0, aborted: 0, last: null };
    if (!opts.api) return;
    class FakeRecognition {
      constructor() { this.lang = ''; this.interimResults = false; this.continuous = false; this.results = []; window.__voice.made++; window.__voice.last = this; }
      start() {
        if (this.running) throw new Error('InvalidStateError');
        this.running = true;
        window.__voice.started++;
        // T-078: Chrome has not let the microphone go yet: this start ends at once ("aborted" or a plain end).
        if (window.__busy > 0) {
          window.__busy--;
          setTimeout(() => { if (window.__busyKind === 'aborted') this.onerror?.({ error: 'aborted' }); this.finish(); }, 30);
        }
      }
      stop() { window.__voice.stopped++; this.finish(window.__stopDelay); }
      abort() { window.__voice.aborted++; this.finish(); }
      // T-078: Chrome takes a while to end after stop() (window.__stopDelay, ms).
      finish(delay = 10) { if (!this.running) return; this.running = false; setTimeout(() => this.onend?.({}), delay ?? 10); }
      emit(text, final) {
        // The browser keeps one list: the finished results, then the one being heard.
        const done = this.results.filter((r) => r.isFinal);
        const r = Object.assign([{ transcript: text, confidence: 0.9 }], { isFinal: final });
        this.results = [...done, r];
        this.onresult?.({ resultIndex: done.length, results: this.results });
        if (final) this.results = [...done, r];
      }
    }
    window.webkitSpeechRecognition = FakeRecognition;
    window.__say = (text, final = true) => window.__voice.last.emit(text, final);
    window.__fail = (code) => { const r = window.__voice.last; r.onerror?.({ error: code }); r.finish(); };
    window.__end = () => window.__voice.last.finish();
  };
}

async function start(page, { api = true, wake = 'ok' } = {}) {
  await prepare(page, { api, wake });
  await page.goto('./');
  await expect(page.locator('[data-screen="courses"]')).toBeVisible();
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await page.reload();
  await expect(page.locator('[data-screen="courses"]')).toBeVisible();
  const zip = asFile(`${C}.zip`, makeZip(toBytes(FILES), { root: C }));
  const r = await page.evaluate(async ({ name, bytes }) => {
    const m = await import('./src/course-import.js');
    try { return m.describeSummary(await m.importCourse([new File([new Uint8Array(bytes)], name)])); } catch (err) { return `ERROR ${m.errorMessage(err)}`; }
  }, { name: zip.name, bytes: [...zip.buffer] });
  expect(r).not.toMatch(/^ERROR/);
  await page.evaluate(async (k) => { const db = await import('./src/db.js'); await db.saveApiKey(k); }, KEY);
}
async function lessonFrame(page) { return (await page.locator('iframe.lesson-frame').elementHandle()).contentFrame(); }
async function openLesson(page) {
  await page.goto(`./#/c/${C}/read/0001`);
  await expect(page.locator('[data-lesson-state="ready"]')).toBeVisible({ timeout: 20000 });
  await expect.poll(() => page.evaluate(() => (window.__lrn || []).some((m) => m.type === 'lrn:anchored')), { timeout: 15000 }).toBe(true);
  return lessonFrame(page);
}
async function select(page, needle) {
  const frame = await lessonFrame(page);
  await page.evaluate(() => { window.__lrn = window.__lrn.filter((m) => m.type !== 'lrn:selection'); });
  await frame.evaluate((needle) => {
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const i = n.data.indexOf(needle);
      if (i < 0) continue;
      const r = document.createRange();
      r.setStart(n, i);
      r.setEnd(n, i + needle.length);
      getSelection().removeAllRanges();
      getSelection().addRange(r);
      n.parentElement.scrollIntoView({ block: 'center' });
      return;
    }
    throw new Error(`not found: ${needle}`);
  }, needle);
  await expect.poll(() => page.evaluate(() => window.__lrn.filter((m) => m.type === 'lrn:selection' && !m.empty).length), { timeout: 3000 }).toBeGreaterThan(0);
}
const visibleOne = async (page, a, b) => {
  const one = page.locator(`[data-action="${a}"], [data-action="${b}"]`).locator('visible=true');
  await expect(one).toHaveCount(1, { timeout: 3000 });
  return one;
};

const panel = (page) => page.locator('[data-field="notes-panel"]');
const noteText = (page) => page.locator('[data-field="note-text"]');
const qField = (page) => page.locator('[data-field="question-text"]');
const mic = (page) => panel(page).locator('[data-action="voice"]');
const voiceStatus = (page) => panel(page).locator('[data-field="voice-status"]');
const interim = (page) => panel(page).locator('[data-field="voice-interim"]');
const answers = (page) => page.locator('[data-field="thread-log"] [data-role="assistant"]');
const say = (page, text, final = true) => page.evaluate(([t, f]) => window.__say(t, f), [text, final]);
const voice = (page) => page.evaluate(() => ({ ...window.__voice, last: window.__voice.last && { lang: window.__voice.last.lang, interimResults: window.__voice.last.interimResults, continuous: window.__voice.last.continuous, running: window.__voice.last.running } }));
const liveNotes = async (page) => (await page.evaluate(async () => (await import('./src/db.js')).list('notes'))).filter((n) => !n.deleted);

async function openNote(page, needle) {
  await select(page, needle);
  await (await visibleOne(page, 'new-note', 'new-note-quick')).click();
  await expect(panel(page)).toHaveAttribute('data-mode', 'note');
  await expect(noteText(page)).toBeFocused();
}
async function openQuestion(page, needle) {
  await select(page, needle);
  await (await visibleOne(page, 'new-question', 'new-question-quick')).click();
  await expect(panel(page)).toHaveAttribute('data-mode', 'thread');
  await expect(qField(page)).toBeFocused();
}

const sse = (events) => events.map(([type, data]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`).join('');
const answerSse = (text) => sse([
  ['message_start', { message: { id: 'msg_fake', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', content: [], usage: { input_tokens: 100, output_tokens: 20 } } }],
  ['content_block_start', { index: 0, content_block: { type: 'text', text: '' } }],
  ['content_block_delta', { index: 0, delta: { type: 'text_delta', text } }],
  ['content_block_stop', { index: 0 }],
  ['message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 20 } }],
  ['message_stop', {}],
]);
async function mockApi(page) {
  const seen = [];
  await page.route(API, async (route) => {
    const r = route.request();
    seen.push(JSON.parse(r.postData()));
    return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'content-type': 'text/event-stream' }, body: answerSse(`Отговор ${seen.length}.`) });
  });
  return seen;
}
const lastUserText = (body) => body.messages.at(-1).content.map((c) => c.text).join('');

/** The fake wake lock and the visibility the test drives (top window only). */
function fakeWake() {
  return (opts) => {
    if (window.top !== window) return;
    window.__vis = 'visible';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => window.__vis });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => window.__vis === 'hidden' });
    const w = (window.__wake = { requests: 0, refused: 0, released: 0, list: [] });
    if (opts.wake === 'none') {
      Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: undefined });
      return;
    }
    class Sentinel extends EventTarget {
      constructor() { super(); this.type = 'screen'; this.released = false; }
      release() {
        if (!this.released) { this.released = true; w.released++; this.dispatchEvent(new Event('release')); }
        return Promise.resolve();
      }
    }
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: {
        request(type) {
          w.requests++;
          if (type !== 'screen') return Promise.reject(new TypeError('type'));
          if (window.__wakeMode === 'refuse') { w.refused++; return Promise.reject(new DOMException('Battery saver', 'NotAllowedError')); }
          const s = new Sentinel();
          w.list.push(s);
          return Promise.resolve(s);
        },
      },
    });
    window.__wakeMode = opts.wake;
    // The system lets the lock go (the page is hidden, battery saver).
    window.__wakeDrop = () => { for (const s of w.list) s.release(); };
  };
}
async function prepare(page, { api = true, wake = 'ok' } = {}) {
  await page.addInitScript(fakeSpeech(), { api });
  await page.addInitScript(fakeWake(), { wake });
  await page.addInitScript(() => {
    if (window.top !== window) return;
    window.__lrn = [];
    window.addEventListener('message', (e) => { if (e.data && e.data.lrn === 1) window.__lrn.push(e.data); });
  });
}
const wakeActive = (page) => page.evaluate(() => window.__wake.list.filter((s) => !s.released).length);
const wake = (page) => page.evaluate(() => ({ requests: window.__wake.requests, refused: window.__wake.refused, released: window.__wake.released }));
/** The screen goes off: the page is hidden (the browser lets the wake lock go). */
const hide = (page) => page.evaluate(() => {
  window.__vis = 'hidden';
  window.__wakeDrop?.();
  document.dispatchEvent(new Event('visibilitychange'));
});
/** The screen is on again. */
const show = (page) => page.evaluate(() => { window.__vis = 'visible'; document.dispatchEvent(new Event('visibilitychange')); });
const SCREEN_OFF = 'Диктовката спря, когато екранът се изключи. Натисни 🎤, за да продължиш.';
const cursorAtEnd = (loc) => loc.evaluate((el) => el.selectionStart === el.value.length && el.selectionEnd === el.value.length);
const draftKeys = (page) => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('lrn-question-draft:')));
/** A discard: the page dies without beforeunload; the browser later loads the same address in a new page. */
async function discard(page, context, url) {
  await page.close({ runBeforeUnload: false });
  const next = await context.newPage();
  next.on('console', (m) => { consoleAll.push(m.text()); if (m.type() === 'error' && !/^Failed to load resource/.test(m.text())) problems.push(m.text()); });
  next.on('pageerror', (e) => problems.push(`pageerror: ${e}`));
  await prepare(next);
  await next.goto(url);
  await expect(next.locator('[data-lesson-state="ready"]')).toBeVisible({ timeout: 20000 });
  return next;
}
const LESSON_URL = `./#/c/${C}/read/0001`;
async function openSettings(page) {
  await page.goto('./#/settings');
  await expect(page.locator('[data-screen="settings"]')).toHaveAttribute('data-loaded', 'yes');
}
const awake = (page, v) => page.locator(`[data-field="screen-awake-${v}"]`);
const awakeHint = (page) => page.locator('[data-field="screen-awake-hint"]');
const savedSettings = (page) => page.evaluate(async () => (await import('./src/db.js')).getSettings());

// ---------------------------------------------------------------------------
test.describe('T078-K no dictated word is lost (both orientations)', () => {
  test('K1 a note: the screen goes off while 🎤 listens — the grey (interim) text goes into the field as final and the note is saved at once; back on: all of it is there, the cursor at the end, 🎤 stopped with the message; 🎤 again goes on', async ({ page }) => {
    await start(page);
    await openLesson(page);
    await openNote(page, 'оценява рисковете');
    await mic(page).click();
    await expect(mic(page)).toHaveAttribute('aria-pressed', 'true');
    await say(page, 'Първо изречение.');
    await say(page, 'още недовършени думи', false);
    await expect(interim(page)).toHaveText('още недовършени думи');
    await expect(noteText(page)).toHaveValue('Първо изречение.');
    await hide(page);
    // At once, before any timer: the field has it all, the 🎤 is idle, the note is in the database.
    expect(await noteText(page).inputValue()).toBe('Първо изречение. още недовършени думи');
    await expect(mic(page)).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(async () => (await liveNotes(page)).map((n) => n.body)).toEqual(['Първо изречение. още недовършени думи']);
    const v = await voice(page);
    expect(v.last.running).toBe(false);
    // A late final of the same words does not come twice (the recognizer is gone).
    await page.evaluate(() => window.__voice.last.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: 'още недовършени думи' }], { isFinal: true })] }));
    await show(page);
    await expect(noteText(page)).toHaveValue('Първо изречение. още недовършени думи');
    await expect(interim(page)).toBeHidden();
    await expect(voiceStatus(page)).toHaveText(SCREEN_OFF);
    expect(await cursorAtEnd(noteText(page))).toBe(true);
    // 🎤 again: the dictation goes on at the end.
    await mic(page).click();
    await expect(mic(page)).toHaveAttribute('aria-pressed', 'true');
    await say(page, 'И продължение.');
    await expect(noteText(page)).toHaveValue('Първо изречение. още недовършени думи И продължение.');
    await mic(page).click();
    await expect.poll(async () => (await liveNotes(page)).map((n) => n.body)).toEqual(['Първо изречение. още недовършени думи И продължение.']);
  });

  test('K2 a new question: the screen goes off — the interim text into the field, the draft kept; back on: the field shows it; a reload: the same place opens with the draft; "Изпрати" sends it all and the draft goes', async ({ page }) => {
    await start(page);
    const seen = await mockApi(page);
    await openLesson(page);
    await openQuestion(page, 'оценява рисковете');
    await mic(page).click();
    await say(page, 'Какво значи');
    await say(page, 'жизнен цикъл', false);
    await hide(page);
    expect(await qField(page).inputValue()).toBe('Какво значи жизнен цикъл');
    expect(await draftKeys(page)).toHaveLength(1);
    await show(page);
    await expect(qField(page)).toHaveValue('Какво значи жизнен цикъл');
    await expect(voiceStatus(page)).toHaveText(SCREEN_OFF);
    expect(await cursorAtEnd(qField(page))).toBe(true);
    // A reload while 🎤 listens again: nothing is lost.
    await mic(page).click();
    await say(page, 'на продукта', false);
    await page.reload();
    await expect(page.locator('[data-lesson-state="ready"]')).toBeVisible({ timeout: 20000 });
    await expect(panel(page)).toBeHidden(); // a reload by the user opens nothing by itself
    await expect.poll(() => page.evaluate(() => (window.__lrn || []).some((m) => m.type === 'lrn:anchored')), { timeout: 15000 }).toBe(true);
    await openQuestion(page, 'оценява рисковете');
    await expect(qField(page)).toHaveValue('Какво значи жизнен цикъл на продукта');
    await page.locator('[data-action="question-send"]').click();
    await expect(answers(page).first()).toHaveAttribute('data-status', 'done', { timeout: 10000 });
    expect(lastUserText(seen[0])).toContain('Въпрос: Какво значи жизнен цикъл на продукта');
    await expect(qField(page)).toHaveValue('');
    expect(await draftKeys(page)).toEqual([]);
  });

  test('K3 a next question: pagehide while 🎤 listens, then the page is discarded — the lesson loads again with the thread open and the whole next question in its field', async ({ page, context }) => {
    await start(page);
    await mockApi(page);
    await openLesson(page);
    await openQuestion(page, 'оценява рисковете');
    await qField(page).fill('Първи въпрос');
    await page.locator('[data-action="question-send"]').click();
    await expect(answers(page).first()).toHaveAttribute('data-status', 'done', { timeout: 10000 });
    await expect(qField(page)).toHaveAttribute('aria-label', 'Следващ въпрос към учителя');
    await qField(page).click();
    await mic(page).click();
    await say(page, 'Следващият въпрос е');
    await say(page, 'за докладването', false);
    await hide(page);
    await page.evaluate(() => { document.dispatchEvent(new Event('freeze')); window.dispatchEvent(new Event('pagehide')); });
    expect(await qField(page).inputValue()).toBe('Следващият въпрос е за докладването');
    const next = await discard(page, context, LESSON_URL);
    await expect(panel(next)).toHaveAttribute('data-mode', 'thread', { timeout: 10000 });
    await expect(answers(next)).toHaveCount(1);
    await expect(qField(next)).toHaveValue('Следващият въпрос е за докладването');
    expect(await cursorAtEnd(qField(next))).toBe(true);
    // Opened once: a later load opens nothing by itself.
    await next.reload();
    await expect(next.locator('[data-lesson-state="ready"]')).toBeVisible({ timeout: 20000 });
    await expect(panel(next)).toBeHidden();
  });

  test('K4 a new note: the page is frozen and discarded while 🎤 listens — the note is in the database with every word and opens again', async ({ page, context }, ti) => {
    landscapeOnly(ti);
    await start(page);
    await openLesson(page);
    await openNote(page, 'Уязвимостите се докладват');
    await mic(page).click();
    await say(page, 'Докладване до', false);
    await hide(page);
    await page.evaluate(() => document.dispatchEvent(new Event('freeze')));
    const next = await discard(page, context, LESSON_URL);
    await expect(panel(next)).toHaveAttribute('data-mode', 'note', { timeout: 10000 });
    await expect(noteText(next)).toHaveValue('Докладване до');
    await expect.poll(async () => (await liveNotes(next)).map((n) => n.body)).toEqual(['Докладване до']);
  });

  test('K5 the recognition ends by itself (a pause, an error, the panel closed) — what was heard (grey) stays in the field', async ({ page }, ti) => {
    landscapeOnly(ti);
    await start(page);
    await openLesson(page);
    await openNote(page, 'оценява рисковете');
    await mic(page).click();
    await say(page, 'край след пауза', false);
    await page.evaluate(() => window.__end());
    await expect(noteText(page)).toHaveValue('край след пауза');
    await expect(mic(page)).toHaveAttribute('aria-pressed', 'false');
    await mic(page).click();
    await say(page, 'и грешка', false);
    await page.evaluate(() => window.__fail('no-speech'));
    await expect(noteText(page)).toHaveValue('край след пауза и грешка');
    await mic(page).click();
    await say(page, 'и затворено', false);
    await page.locator('[data-action="note-done"]').click();
    await expect(panel(page)).toBeHidden();
    await expect.poll(async () => (await liveNotes(page)).map((n) => n.body)).toEqual(['край след пауза и грешка и затворено']);
  });

  test('K6 the question about the whole lesson: the screen goes off while 🎤 listens, then a discard — the list opens again with the question in its field', async ({ page, context }, ti) => {
    landscapeOnly(ti);
    await start(page);
    await openLesson(page);
    await page.locator('[data-action="questions"]').click();
    await qField(page).click();
    await mic(page).click();
    await say(page, 'За целия урок', false);
    await hide(page);
    expect(await qField(page).inputValue()).toBe('За целия урок');
    const next = await discard(page, context, LESSON_URL);
    await expect(panel(next)).toHaveAttribute('data-mode', 'questions', { timeout: 10000 });
    await expect(qField(next)).toHaveValue('За целия урок');
  });
});

test.describe('T078-W the screen wake lock', () => {
  test('W1 always while 🎤 listens (the setting is "Изключено"): taken at the start, let go at the stop; lost when the page is hidden, the dictation stopped then, so not taken again', async ({ page }) => {
    await start(page);
    await openLesson(page);
    expect(await wakeActive(page)).toBe(0);
    await openNote(page, 'оценява рисковете');
    await mic(page).click();
    await expect.poll(() => wakeActive(page)).toBe(1);
    await mic(page).click();
    await expect.poll(() => wakeActive(page)).toBe(0);
    await mic(page).click();
    await expect.poll(() => wakeActive(page)).toBe(1);
    // Released by the system while it listens and the page stays visible: asked again at the next visible.
    await page.evaluate(() => window.__wakeDrop());
    await expect.poll(() => wakeActive(page)).toBe(0);
    await show(page);
    await expect.poll(() => wakeActive(page)).toBe(1);
    await hide(page);
    expect(await wakeActive(page)).toBe(0);
    await show(page);
    await page.waitForTimeout(200);
    expect(await wakeActive(page)).toBe(0); // the dictation stopped with the screen
    await expect(mic(page)).toHaveAttribute('aria-pressed', 'false');
  });

  test('W2 "Не изключвай екрана": Изключено by default; "Докато урокът е отворен" is kept, held in a lesson only, taken again after the screen was off, let go when the lesson closes', async ({ page }) => {
    await start(page);
    await openSettings(page);
    await expect(page.locator('[data-field="screen-awake"]')).toHaveAttribute('data-support', 'ok');
    await expect(awake(page, 'off')).toBeChecked();
    for (const v of ['off', 'lesson', 'app']) await expect(awake(page, v)).toBeEnabled();
    await page.locator('label[for="settings-screen-awake-lesson"]').click();
    await expect.poll(async () => (await savedSettings(page)).screenAwake).toBe('lesson');
    expect(await wakeActive(page)).toBe(0);
    await openLesson(page);
    await expect.poll(() => wakeActive(page)).toBe(1);
    await hide(page);
    expect(await wakeActive(page)).toBe(0);
    await show(page);
    await expect.poll(() => wakeActive(page)).toBe(1);
    // Dictation in the lesson: still one lock; its stop does not let go of the lesson's.
    await openNote(page, 'оценява рисковете');
    await mic(page).click();
    await mic(page).click();
    await page.waitForTimeout(100);
    expect(await wakeActive(page)).toBe(1);
    await page.goto(`./#/c/${C}`);
    await expect.poll(() => wakeActive(page)).toBe(0);
    await page.reload();
    await openSettings(page);
    await expect(awake(page, 'lesson')).toBeChecked();
  });

  test('W3 "Докато приложението е отворено": held on every screen, after a reload too; "Изключено" lets it go', async ({ page }, ti) => {
    landscapeOnly(ti);
    await start(page);
    await openSettings(page);
    await page.locator('label[for="settings-screen-awake-app"]').click();
    await expect.poll(() => wakeActive(page)).toBe(1);
    await page.goto('./');
    await expect(page.locator('[data-screen="courses"]')).toBeVisible();
    await page.reload();
    await expect(page.locator('[data-screen="courses"]')).toBeVisible();
    await expect.poll(() => wakeActive(page)).toBe(1);
    await hide(page);
    await show(page);
    await expect.poll(() => wakeActive(page)).toBe(1);
    await openSettings(page);
    await expect(awake(page, 'app')).toBeChecked();
    await page.locator('label[for="settings-screen-awake-off"]').click();
    await expect.poll(() => wakeActive(page)).toBe(0);
  });

  test('W4b the device refuses at the choice itself ("Докато приложението е отворено"): the choice is kept, the others inactive with the reason', async ({ page }, ti) => {
    landscapeOnly(ti);
    await start(page, { wake: 'refuse' });
    await openSettings(page);
    await expect(page.locator('[data-field="screen-awake"]')).toHaveAttribute('data-support', 'ok');
    await page.locator('label[for="settings-screen-awake-app"]').click();
    await expect(page.locator('[data-field="screen-awake"]')).toHaveAttribute('data-support', 'refused');
    await expect(awake(page, 'app')).toBeChecked();
    await expect(awake(page, 'lesson')).toBeDisabled();
    await expect(awake(page, 'off')).toBeEnabled();
    expect((await savedSettings(page)).screenAwake).toBe('app');
  });

  test('W4 the device refuses (battery saver): the dictation works without it; the choices that need it are inactive with the reason, "Изключено" stays', async ({ page }) => {
    await start(page, { wake: 'refuse' });
    await openLesson(page);
    await openNote(page, 'оценява рисковете');
    await mic(page).click();
    await expect(mic(page)).toHaveAttribute('aria-pressed', 'true');
    await say(page, 'без заключване');
    await expect(noteText(page)).toHaveValue('без заключване');
    expect((await wake(page)).refused).toBeGreaterThanOrEqual(1);
    await mic(page).click();
    // The refusal is known already (from the dictation): the settings say it at once.
    await openSettings(page);
    await expect(page.locator('[data-field="screen-awake"]')).toHaveAttribute('data-support', 'refused');
    await expect(awakeHint(page)).toContainText('Устройството не позволи екранът да остане включен');
    await expect(awake(page, 'lesson')).toBeDisabled();
    await expect(awake(page, 'app')).toBeDisabled();
    await expect(awake(page, 'off')).toBeEnabled();
    await page.locator('label[for="settings-screen-awake-off"]').click();
    await expect.poll(async () => (await savedSettings(page)).screenAwake).toBe('off');
  });

  test('W5 no Wake Lock API: the setting is inactive with the reason; the dictation works and keeps its words', async ({ page }, ti) => {
    landscapeOnly(ti);
    await start(page, { wake: 'none' });
    await openSettings(page);
    await expect(page.locator('[data-field="screen-awake"]')).toHaveAttribute('data-support', 'none');
    for (const v of ['off', 'lesson', 'app']) await expect(awake(page, v)).toBeDisabled();
    await expect(awakeHint(page)).toContainText('Този браузър не може да държи екрана включен');
    await openLesson(page);
    await openNote(page, 'оценява рисковете');
    await mic(page).click();
    await say(page, 'работи и така', false);
    await hide(page);
    expect(await noteText(page).inputValue()).toBe('работи и така');
    await show(page);
    await expect(voiceStatus(page)).toHaveText(SCREEN_OFF);
  });
});

test.describe('T078-M the 🎤 is never a "dead" press: a clear state and a message in Bulgarian', () => {
  test.beforeEach(({}, ti) => landscapeOnly(ti));
  const running = (page) => page.evaluate(() => Boolean(window.__voice.last?.running));
  const made = (page) => page.evaluate(() => window.__voice.made);

  test('M1 a press again right after a stop (Chrome still ending): the 🎤 is idle at once ("Спира…"), the press listens again when the end comes — not a second stop', async ({ page }) => {
    await start(page);
    await openLesson(page);
    await openNote(page, 'оценява рисковете');
    await page.evaluate(() => { window.__stopDelay = 700; });
    await mic(page).click();
    await say(page, 'Първо.');
    await mic(page).click();
    await expect(mic(page)).toHaveAttribute('aria-pressed', 'false');
    await expect(voiceStatus(page)).toHaveText('Спира…');
    await mic(page).click();
    await expect(mic(page)).toHaveAttribute('aria-pressed', 'true');
    await expect(voiceStatus(page)).toContainText('Слуша…');
    await expect.poll(() => made(page)).toBe(2);
    await expect.poll(() => running(page)).toBe(true);
    await say(page, 'Второ.');
    await expect(noteText(page)).toHaveValue('Първо. Второ.');
    // Pressed twice while stopping: no restart.
    await mic(page).click();
    await mic(page).click();
    await mic(page).click();
    await expect(mic(page)).toHaveAttribute('aria-pressed', 'false');
    await page.waitForTimeout(900);
    expect(await running(page)).toBe(false);
    await expect(mic(page)).toHaveAttribute('aria-pressed', 'false');
    await expect(voiceStatus(page)).toHaveText('Готово: провери текста преди запис.');
  });

  test('M2 a start that ends at once (the microphone not let go yet): one quiet retry and it listens; twice: idle with "Микрофонът още не е готов…", the next press works', async ({ page }) => {
    await start(page);
    await openLesson(page);
    await openNote(page, 'оценява рисковете');
    await page.evaluate(() => { window.__busy = 1; window.__busyKind = 'end'; });
    await mic(page).click();
    await expect.poll(() => made(page)).toBe(2);
    await expect.poll(() => running(page)).toBe(true);
    await expect(mic(page)).toHaveAttribute('aria-pressed', 'true');
    await expect(voiceStatus(page)).toContainText('Слуша…');
    await say(page, 'след повторение');
    await expect(noteText(page)).toHaveValue('след повторение');
    await mic(page).click();
    await expect(mic(page)).toHaveAttribute('aria-pressed', 'false');
    for (const kind of ['end', 'aborted']) {
      await page.evaluate((k) => { window.__busy = 2; window.__busyKind = k; }, kind);
      await mic(page).click();
      await expect(mic(page)).toHaveAttribute('aria-pressed', 'false', { timeout: 3000 });
      await expect(voiceStatus(page)).toHaveText('Микрофонът още не е готов. Натисни 🎤 пак след секунда.');
    }
    await mic(page).click();
    await expect(mic(page)).toHaveAttribute('aria-pressed', 'true');
    await say(page, 'и пак');
    await expect(noteText(page)).toHaveValue('след повторение и пак');
  });

  test('M3 Chrome ends by itself after a pause (no error): the 🎤 shows it stopped and says so; with text and without', async ({ page }) => {
    await start(page);
    await openLesson(page);
    await openNote(page, 'оценява рисковете');
    await mic(page).click();
    await say(page, 'казано');
    await page.evaluate(() => window.__end());
    await expect(mic(page)).toHaveAttribute('aria-pressed', 'false');
    await expect(voiceStatus(page)).toHaveText('Диктовката спря след пауза; текстът е в полето. Натисни 🎤, за да продължиш.');
    await mic(page).click();
    await page.waitForTimeout(1700); // longer than "at once"
    await page.evaluate(() => window.__end());
    await expect(mic(page)).toHaveAttribute('aria-pressed', 'false');
    await expect(voiceStatus(page)).toHaveText('Диктовката спря (пауза). Натисни 🎤, за да говориш пак.');
    await mic(page).click();
    await expect(voiceStatus(page)).toContainText('Слуша…');
  });

  test('M4 no permission: idle, the message in Bulgarian; the next press tries again ("Слуша…"), and the system taking the microphone says so', async ({ page }) => {
    await start(page);
    await openLesson(page);
    await openNote(page, 'оценява рисковете');
    await mic(page).click();
    await page.evaluate(() => window.__fail('not-allowed'));
    await expect(mic(page)).toHaveAttribute('aria-pressed', 'false');
    await expect(voiceStatus(page)).toContainText('Няма разрешение за микрофона');
    await mic(page).click();
    await expect(mic(page)).toHaveAttribute('aria-pressed', 'true');
    await expect(voiceStatus(page)).toContainText('Слуша…');
    await page.waitForTimeout(1700);
    await page.evaluate(() => window.__fail('aborted'));
    await expect(mic(page)).toHaveAttribute('aria-pressed', 'false');
    await expect(voiceStatus(page)).toHaveText('Диктовката беше прекъсната (микрофонът е зает). Натисни 🎤 пак.');
  });

  test('M5 a question → a note without stopping: the question keeps its words (draft), the note\'s 🎤 is idle and works (also when Chrome is not ready at once); nothing goes into the wrong field', async ({ page }) => {
    await start(page);
    await openLesson(page);
    await openQuestion(page, 'оценява рисковете');
    await mic(page).click();
    await say(page, 'Въпросът');
    await say(page, 'недовършен', false);
    await openNote(page, 'Уязвимостите се докладват');
    await expect(mic(page)).toHaveAttribute('aria-pressed', 'false');
    await expect(voiceStatus(page)).toHaveText('');
    await page.evaluate(() => { window.__busy = 1; window.__busyKind = 'aborted'; });
    await mic(page).click();
    await expect.poll(() => running(page)).toBe(true);
    await say(page, 'Бележката');
    await expect(noteText(page)).toHaveValue('Бележката');
    await mic(page).click();
    await expect.poll(async () => (await liveNotes(page)).map((n) => n.body)).toEqual(['Бележката']);
    await openQuestion(page, 'оценява рисковете');
    await expect(qField(page)).toHaveValue('Въпросът недовършен');
  });

  test('M6 a new note opened while 🎤 listens in the old one: the old note keeps every word; the new note\'s 🎤 is idle and works', async ({ page }) => {
    await start(page);
    await openLesson(page);
    await openNote(page, 'оценява рисковете');
    await mic(page).click();
    await say(page, 'Старата');
    await say(page, 'бележка', false);
    await openNote(page, 'Уязвимостите се докладват');
    await expect(noteText(page)).toHaveValue('');
    await expect(mic(page)).toHaveAttribute('aria-pressed', 'false');
    await mic(page).click();
    await expect(mic(page)).toHaveAttribute('aria-pressed', 'true');
    await say(page, 'Новата');
    await expect(noteText(page)).toHaveValue('Новата');
    await mic(page).click();
    await expect.poll(async () => (await liveNotes(page)).map((n) => n.body).sort()).toEqual(['Новата', 'Старата бележка']);
  });

  test('M7 after the screen was off and on: the 🎤 works at the first press (also when Chrome is not ready at once)', async ({ page }) => {
    await start(page);
    await openLesson(page);
    await openNote(page, 'оценява рисковете');
    await mic(page).click();
    await say(page, 'преди');
    await hide(page);
    await show(page);
    await expect(voiceStatus(page)).toHaveText(SCREEN_OFF);
    await page.evaluate(() => { window.__busy = 1; window.__busyKind = 'aborted'; });
    await mic(page).click();
    await expect(mic(page)).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => running(page)).toBe(true);
    await say(page, 'след');
    await expect(noteText(page)).toHaveValue('преди след');
  });
});
