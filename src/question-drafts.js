// T-078: the draft of a question (a new question, a next question in a thread,
// a question about the lesson as a whole, a question in a topic) is kept in
// localStorage at every change and when the page is hidden / frozen / unloaded,
// so that no word is lost when the screen turns off during a dictation, the
// browser freezes the page or discards it (and loads it again later).
//
// - One key per place: `lrn-question-draft:<lessonId>:<place>`; the place is
//   the thread, the mark, the selection, the topic's place or the lesson.
// - Restored when the same place is opened again (the field shows the text),
//   and — after the page was loaded again (a discard) — the panel that was
//   open when the page went is opened again with it (`lrn-open-panel`).
// - Removed when the question is sent or the field is emptied. Older than a
//   week: dropped. Same origin as the database; the lesson runs in an opaque
//   origin and cannot read it. Nothing here is sent anywhere.
const PREFIX = 'lrn-question-draft:';
const OPEN_KEY = 'lrn-open-panel';
const WEEK_MS = 7 * 864e5;
const DAY_MS = 864e5;
const MAX = 20000;

const storage = () => { try { return window.localStorage; } catch { return null; } };
const read = (key) => {
  try {
    const v = JSON.parse(storage()?.getItem(key) || 'null');
    return v && typeof v === 'object' ? v : null;
  } catch { return null; }
};
const write = (key, value) => { try { storage()?.setItem(key, JSON.stringify(value)); return true; } catch { return false; } };
const drop = (key) => { try { storage()?.removeItem(key); } catch { /* */ } };

/** A short stable hash of a string (a place inside a topic). */
function hash(text) {
  let x = 5381;
  for (let i = 0; i < text.length; i++) x = ((x * 33) ^ text.charCodeAt(i)) >>> 0;
  return x.toString(36);
}

/** The place of a question: { threadId } or a draft ({ place, topicId } / {} for the lesson). */
export function questionPlace({ threadId = null, draft = null } = {}) {
  if (typeof threadId === 'string' && threadId) return `t:${threadId}`;
  const d = draft && typeof draft === 'object' ? draft : {};
  const p = d.place || {};
  if (d.topicId) return `p:${d.topicId}:${hash(JSON.stringify(p.selector || d.quote || ''))}`;
  if (typeof p.annotationId === 'string' && p.annotationId) return `a:${p.annotationId}`;
  const pos = p.selection?.position;
  if (Number.isInteger(pos?.start) && Number.isInteger(pos?.end)) return `s:${pos.start}-${pos.end}`;
  return 'lesson';
}
const keyOf = (lessonId, place) => `${PREFIX}${lessonId}:${place}`;

/** A draft fit for JSON (the annotation record is not kept, only its id). */
function plainDraft(draft) {
  if (!draft || typeof draft !== 'object') return null;
  const { annotation, ...rest } = draft;
  try { return JSON.parse(JSON.stringify({ ...rest, annotationId: annotation?.id || null })); } catch { return null; }
}

/** Keep the text of a question field now (synchronous). An empty text removes the draft. */
export function keepQuestionDraft({ lessonId, threadId = null, draft = null, text }) {
  if (typeof lessonId !== 'string') return;
  const key = keyOf(lessonId, questionPlace({ threadId, draft }));
  const t = String(text ?? '');
  if (!t.trim()) { drop(key); return; }
  write(key, { lessonId, threadId: threadId || null, draft: threadId ? null : plainDraft(draft), text: t.slice(0, MAX), at: Date.now() });
}

/** The kept text of a place, or '' (an old draft is dropped). */
export function questionDraftText({ lessonId, threadId = null, draft = null }) {
  if (typeof lessonId !== 'string') return '';
  const key = keyOf(lessonId, questionPlace({ threadId, draft }));
  const kept = read(key);
  if (!kept) return '';
  if (!(Date.now() - Number(kept.at) < WEEK_MS) || typeof kept.text !== 'string') { drop(key); return ''; }
  return kept.text;
}

/** The question was sent: its drafts (the draft and the thread it became) go. */
export function dropQuestionDraft({ lessonId, places = [] }) {
  for (const p of places) if (p) drop(keyOf(lessonId, questionPlace(p)));
}

/**
 * The panel open when the page went (hidden / frozen / unloaded):
 * { lessonId, kind: 'note' | 'question', noteId?, draft?, threadId?, list?, at }.
 * Written when the page is hidden, removed when it is visible again (the page
 * lived on) or when the panel is opened again after a new load.
 */
export function keepOpenPanel(entry) {
  if (!entry) { drop(OPEN_KEY); return; }
  write(OPEN_KEY, { ...entry, draft: entry.draft ? plainDraft(entry.draft) : null, at: Date.now() });
}
export function clearOpenPanel() { drop(OPEN_KEY); }
/** The panel to open again in `lessonId` (once; at most a day old), or null. */
export function takeOpenPanel(lessonId) {
  const kept = read(OPEN_KEY);
  if (!kept) return null;
  if (kept.lessonId !== lessonId) {
    if (!(Date.now() - Number(kept.at) < DAY_MS)) drop(OPEN_KEY);
    return null;
  }
  drop(OPEN_KEY);
  return Date.now() - Number(kept.at) < DAY_MS ? kept : null;
}
