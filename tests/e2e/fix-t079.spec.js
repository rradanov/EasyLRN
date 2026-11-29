// T-079 (0.19.2) — the fixes of T026-D1 / D2 / D3 from the user's side.
//
// - D1: an honest user reads the notes of a lesson one after another: a tap on
//   the text of a note opens it, ✕ / Escape / "Готово" closes it, a tap on the
//   next note opens that one — again and again, in both orientations. After
//   closing, the focus is in the app (never in the lesson's frame). A tap within
//   5 s of a press in the app still does nothing (T-077), and the next tap after
//   that opens. A lesson that takes the focus and forges lrn:tap still opens
//   nothing — also around a long press in the app (T042-I3).
// - D2: "Размер на текста" applies to the text of a topic (and an answer) in the panel.
// - D3: see expand-t026 C-F1 (strict since 0.19.2).
// No API request is made; a made-up course (D-026).
import { test, expect } from '@playwright/test';
import { makeZip, asFile } from '../fixtures/zips.mjs';
import { strToU8 } from '../../vendor/fflate.js';

test.describe.configure({ timeout: 120000 });
test.use({ trace: 'off' });

const C = 'LRN-T79';
let problems;
let external;
test.beforeEach(async ({ page, context }) => {
  problems = [];
  external = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e}`));
  page.on('dialog', (d) => { problems.push(`dialog: ${d.message()}`); d.dismiss().catch(() => {}); });
  await context.route(/^(https?|wss?):\/\/(?!localhost)/, (route) => { external.push(route.request().url()); return route.abort(); });
});
test.afterEach(() => {
  expect(problems).toEqual([]);
  expect(external).toEqual([]);
});

const toBytes = (files) => Object.fromEntries(Object.entries(files).map(([p, v]) => [p, typeof v === 'string' ? strToU8(v) : v]));
const lessonHtml = (title, body) => `<!DOCTYPE html><html lang="bg"><head><meta charset="utf-8"><title>${title}</title></head><body><main><h1>${title}</h1>${body}</main></body></html>`;
const BODY = `<h2>Обхват</h2><p id="p1">Измисленият регламент се прилага за играчки с батерии.</p>
<p id="p2">Производителят пази дневник на промените.</p><p id="p3">Грешките се отбелязват в червената тетрадка.</p>
<input id="v1" aria-label="v1">`;
// A lesson that, armed `from` ms after it loads, takes the focus whenever the app
// has it and sends lrn:tap with every annotation id it knows, every 40 ms.
const thief = (from) => `<script>(() => {
  const t0 = Date.now(); let ids = [];
  addEventListener('message', (e) => { const d = e.data; if (d && d.type === 'lrn:annotations' && Array.isArray(d.items)) ids = d.items.map((x) => x.id); });
  setInterval(() => {
    if (Date.now() - t0 < ${from}) return;
    if (!document.hasFocus()) document.getElementById('v1').focus({ preventScroll: true });
    for (const id of ids) parent.postMessage({ lrn: 1, type: 'lrn:tap', annotationId: id }, '*');
  }, 40);
})();</script>`;
const files = (extra = '') => ({
  'INDEX.md': `# ${C}\n\n## Уроци\n| # | Заглавие |\n|---|---|\n| 0001 | Първи урок |\n`,
  'MISSION.md': '# Мисия\n\nИзмислена мисия.\n',
  'lessons/0001-parvi.html': lessonHtml('Първи урок', BODY + extra),
});

async function start(page, { extra = '', settings = null } = {}) {
  await page.goto('./');
  await expect(page.locator('[data-screen="courses"]')).toBeVisible();
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await page.reload();
  await expect(page.locator('[data-screen="courses"]')).toBeVisible();
  const zip = asFile(`${C}.zip`, makeZip(toBytes(files(extra)), { root: C }));
  const r = await page.evaluate(async ({ name, bytes }) => {
    const m = await import('./src/course-import.js');
    try { return m.describeSummary(await m.importCourse([new File([new Uint8Array(bytes)], name)])); } catch (err) { return `ERROR ${m.errorMessage(err)}`; }
  }, { name: zip.name, bytes: [...zip.buffer] });
  expect(r).not.toMatch(/^ERROR/);
  if (settings) await page.evaluate(async (s) => { const db = await import('./src/db.js'); await db.saveSettings(s); }, settings);
}
const lessonFrame = async (page) => (await page.locator('iframe.lesson-frame').elementHandle()).contentFrame();
async function openLesson(page) {
  await page.goto(`./#/c/${C}/read/0001`);
  await expect(page.locator('[data-lesson-state="ready"]')).toBeVisible({ timeout: 20000 });
  await expect(page.locator('[data-anchored]').first()).toHaveAttribute('data-anchored', /\d+/, { timeout: 15000 });
}
async function select(page, needle) {
  const frame = await lessonFrame(page);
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
      return;
    }
    throw new Error(`not found: ${needle}`);
  }, needle);
}
async function textBox(page, needle) {
  const frame = await lessonFrame(page);
  const r = await frame.evaluate((needle) => {
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const i = n.data.indexOf(needle);
      if (i < 0) continue;
      const rg = document.createRange();
      rg.setStart(n, i);
      rg.setEnd(n, i + needle.length);
      const b = rg.getClientRects()[0];
      return { x: b.left + Math.min(10, b.width / 2), y: b.top + b.height / 2 };
    }
    return null;
  }, needle);
  const box = await page.locator('iframe.lesson-frame').boundingBox();
  return { x: box.x + r.x, y: box.y + r.y };
}
const panel = (page) => page.locator('[data-field="notes-panel"]');
const noteText = (page) => page.locator('[data-field="note-text"]');
const notesInDb = (page) => page.evaluate(async () => (await (await import('./src/db.js')).list('notes')).filter((n) => !n.deleted).map((n) => n.body));
async function newNote(page, needle, text) {
  await select(page, needle);
  await page.locator('[data-action="new-note"], [data-action="new-note-quick"]').locator('visible=true').click();
  await noteText(page).pressSequentially(text);
  await expect.poll(async () => (await notesInDb(page)).includes(text), { timeout: 5000 }).toBe(true);
  await page.locator('[data-action="close-notes-panel"]').click();
  await expect(panel(page)).toBeHidden();
}
const NOTES = [['прилага за играчки', 'Първа'], ['пази дневник', 'Втора'], ['червената тетрадка', 'Трета']];
// A tap of the user on the text of the lesson (a touch on a tablet).
const tap = async (page, needle) => { const p = await textBox(page, needle); await page.touchscreen.tap(p.x, p.y); };
const focusInFrame = (page) => page.evaluate(() => document.activeElement?.localName === 'iframe');

test.describe('T079-D1 reading notes one after another (T026-D1)', () => {
  test('D1a open a note by a tap in the lesson → close (✕, Escape, „Готово“) → wait → tap ANOTHER note: it opens; every time; the focus after closing is in the app', async ({ page }) => {
    await start(page);
    await openLesson(page);
    for (const [needle, text] of NOTES) await newNote(page, needle, text);
    const closes = ['✕', 'Escape', 'Готово', '✕', 'Escape'];
    const order = [0, 1, 2, 0, 2, 1];
    await page.waitForTimeout(5600); // T-077: 5 s after the last press in the app
    for (let i = 0; i < order.length; i++) {
      const [needle, text] = NOTES[order[i]];
      await tap(page, needle);
      await expect(noteText(page)).toHaveValue(text, { timeout: 3000 });
      if (i === order.length - 1) break;
      const how = closes[i];
      if (how === '✕') await page.locator('[data-action="close-notes-panel"]').click();
      else if (how === 'Escape') await page.keyboard.press('Escape');
      else await page.locator('[data-action="note-done"]').click();
      await expect(panel(page)).toBeHidden();
      expect(await focusInFrame(page), `focus after ${how}`).toBe(false);
      await page.waitForTimeout(5600);
    }
  });

  test('D1b a tap within 5 s of ✕ does nothing (T-077, by design); the next tap after the 5 s — with no press in the app between — opens the note', async ({ page }) => {
    await start(page);
    await openLesson(page);
    await newNote(page, NOTES[0][0], NOTES[0][1]);
    await newNote(page, NOTES[1][0], NOTES[1][1]);
    await page.waitForTimeout(1500);
    await tap(page, NOTES[0][0]);
    await page.waitForTimeout(800);
    await expect(panel(page)).toBeHidden();
    await page.waitForTimeout(5600);
    await tap(page, NOTES[1][0]);
    await expect(noteText(page)).toHaveValue(NOTES[1][1], { timeout: 3000 });
    // And so on: close, wait, the other one.
    await page.keyboard.press('Escape');
    await expect(panel(page)).toBeHidden();
    await page.waitForTimeout(5600);
    await tap(page, NOTES[0][0]);
    await expect(noteText(page)).toHaveValue(NOTES[0][1], { timeout: 3000 });
  });

  test('D1c a lesson that takes the focus and forges lrn:tap opens nothing — not after ✕, not 12 s later, not around a long press in the app; a real tap still opens', async ({ page }, ti) => {
    test.skip(ti.project.name !== 'tablet-landscape', 'the logic does not depend on the layout');
    // Every opening of the panel, with its time (read only at the end: an evaluate
    // or a locator check is a user activation in Chromium, T042-I3).
    await page.addInitScript(() => {
      if (window.top !== window) return;
      window.__opens = [];
      new MutationObserver(() => {
        const p = document.querySelector('[data-field="notes-panel"]');
        const mode = p && !p.hidden && p.getAttribute('data-mode');
        if (mode && window.__opens.at(-1)?.mode !== mode) window.__opens.push({ mode, at: Date.now() });
        if (!mode && window.__opens.at(-1)?.mode) window.__opens.push({ mode: null, at: Date.now() });
      }).observe(document, { subtree: true, attributes: true, childList: true });
    });
    await start(page, { extra: thief(20000) });
    await openLesson(page);
    await newNote(page, NOTES[0][0], NOTES[0][1]);
    await newNote(page, NOTES[1][0], NOTES[1][1]);
    const armed = Date.now();
    // Armed 20 s after the lesson loaded: it steals the focus and taps every 40 ms.
    await page.waitForTimeout(34000);
    // A long press (6 s) on a blank part of the app: its activation comes at the end.
    const bar = await page.locator('header, [data-field="reader-topbar"]').first().boundingBox();
    const client = await page.context().newCDPSession(page);
    const pt = { x: bar.x + bar.width / 2, y: bar.y + Math.min(6, bar.height / 2) };
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [pt] });
    await page.waitForTimeout(6000);
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(6000);
    // The user's own tap, more than 5 s after the press: opens.
    const userTap = Date.now();
    const p = await textBox(page, NOTES[1][0]);
    await page.touchscreen.tap(p.x, p.y);
    await expect(panel(page)).toBeVisible({ timeout: 3000 });
    const opens = await page.evaluate(() => window.__opens);
    expect(opens.filter((o) => o.at > armed - 1000 && o.at < userTap && o.mode)).toEqual([]);
  });
});

test.describe('T079-D2 the text size in the panel (T026-D2)', () => {
  test('D2 "Размер на текста" 160 %: the text of an app document in the panel is 1.6 × its size at 100 %; back to 100 % it is as before', async ({ page }, ti) => {
    test.skip(ti.project.name !== 'tablet-landscape', 'the logic does not depend on the layout');
    await start(page);
    const size = () => page.evaluate(() => {
      const d = document.createElement('div');
      d.className = 'app-doc';
      d.innerHTML = '<div class="app-doc__body"><p>Текст</p></div>';
      document.body.append(d);
      const px = parseFloat(getComputedStyle(d.querySelector('p')).fontSize);
      d.remove();
      return px;
    });
    const base = await size();
    await page.evaluate(async () => { const db = await import('./src/db.js'); await db.saveSettings({ fontScale: 1.6 }); });
    expect(await size()).toBeCloseTo(base * 1.6, 0);
    await page.reload();
    await expect(page.locator('[data-screen="courses"]')).toBeVisible();
    await expect.poll(size).toBeCloseTo(base * 1.6, 0);
    await page.evaluate(async () => { const db = await import('./src/db.js'); await db.saveSettings({ fontScale: 1 }); });
    expect(await size()).toBeCloseTo(base, 1);
  });
});
