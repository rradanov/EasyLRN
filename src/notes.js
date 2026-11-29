// Notes on a lesson (T-017, D-045, D-013, D-039, D-012).
//
// - A note is a `Note` record on an annotation of the lesson (store `notes`,
//   index by_annotation; no migration: the store exists since v1 and is in
//   BACKUP_STORES). The annotation carries the place (D-012 selectors on the
//   DocRef of the lesson, D-039 ids), so a note follows it through a changed
//   lesson: ok / "провери" (fuzzy) / "неприкачена" (orphan) — never lost.
// - A note on selected text that is not marked: an annotation WITHOUT a
//   colour (`color: null`) + the note. A note on a mark: the mark's own
//   annotation. One note per place (D-045): a second "Бележка" on the same or
//   an overlapping place opens the note that is there.
// - Deleting a note is soft (it can be brought back: "Върни"); an annotation
//   without a colour and without anything else on it goes with its last note.
// - The eraser never deletes a note (D-045): on a mark with a note it only
//   takes the colour away (src/screens/mark-tools.js).
// - NOTHING of a note ever goes to the lesson: the bridge gets the annotation
//   (id, colour null, selector = a quote of the lesson itself), never the body.
import { STORES, byIndex, list, create, get, update, remove, restore, getAnnotation, updateAnnotation, annotationsFor, createNote, COLORS } from './db.js';
import { lessonRef, lessonAnnotations, annotateSelection, annotationDependents } from './annotations.js';
import { annotateDocument, ownTopic } from './topics.js';

export const MAX_NOTE_LENGTH = 20000;

/** The annotation `id`, if it is on `lesson` (never one of another document). */
async function ownAnnotation(lesson, id, opts) {
  const a = typeof id === 'string' ? await getAnnotation(id, opts) : null;
  const ref = lessonRef(lesson);
  if (!a || a.target?.type !== ref.type || a.target?.id !== ref.id) throw new Error('not an annotation of this lesson');
  return a;
}

const clip = (body) => String(body ?? '').slice(0, MAX_NOTE_LENGTH);
const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * The notes of a lesson: [{ note, annotation }], one per annotation (the
 * oldest live note of it), the annotations in their stored order.
 * T018-I4: one read of the store `notes` (not one request per annotation:
 * 5000 marks made every redraw slow).
 */
export async function lessonNotes(lesson) {
  if (flushRun) await flushRun; // a text kept at the last pagehide is in first (never throws)
  const [annotations, all] = await Promise.all([lessonAnnotations(lesson), list(STORES.notes)]);
  const first = new Map(); // annotation id → its oldest live note
  for (const note of all) {
    const had = first.get(note.annotationId);
    if (!had || byId(note, had) < 0) first.set(note.annotationId, note);
  }
  const out = [];
  for (const annotation of annotations) {
    const note = first.get(annotation.id);
    if (note) out.push({ note, annotation });
  }
  return out;
}

/**
 * The annotation of a note is live again (T018-D6 / D10): one deleted since
 * (the eraser took a mark whose note was deleted, or another tab) comes back
 * as a place with a note only (`color: null`) — the note is never invisible.
 * Returns true when it had to be brought back.
 */
async function reviveAnnotation(lesson, id) {
  const a = await ownAnnotation(lesson, id, { includeDeleted: true });
  if (!a.deleted) return false;
  await updateAnnotation(id, { deleted: false, color: null });
  return true;
}

/**
 * Save the text of a note. `draft` is { noteId } for a note that exists,
 * { annotationId } for a new note on an annotation of the lesson (a mark), or
 * { selection } for a new note on selected text (a new annotation without a
 * colour). Returns { note, annotation, createdAnnotation }.
 */
export async function saveNote({ course, lesson, draft, body }) {
  const text = clip(body);
  if (draft.noteId) {
    // T018-D10: the note may have been deleted meanwhile (another tab, "Изтрий"
    // there): what is typed here is not lost — the note comes back with it.
    const note = await get(STORES.notes, draft.noteId, { includeDeleted: true });
    if (!note) throw new Error('note not found');
    const revivedAnnotation = await reviveAnnotation(lesson, note.annotationId);
    const annotation = await ownAnnotation(lesson, note.annotationId);
    const saved = await update(STORES.notes, note.id, { body: text, deleted: false });
    return { note: saved, annotation, createdAnnotation: revivedAnnotation, revived: !!note.deleted || revivedAnnotation };
  }
  let annotation;
  let createdAnnotation = false;
  if (draft.annotationId) {
    annotation = await ownAnnotation(lesson, draft.annotationId);
    // One note per place: a note already there is the one to write in.
    const existing = (await byIndex(STORES.notes, 'by_annotation', annotation.id)).sort((a, b) => (a.id < b.id ? -1 : 1))[0];
    if (existing) {
      const saved = await update(STORES.notes, existing.id, { body: text });
      return { note: saved, annotation, createdAnnotation: false };
    }
  } else if (draft.selection) {
    annotation = await annotateSelection({ course, lesson, selection: draft.selection, color: null });
    createdAnnotation = true;
  } else {
    throw new TypeError('no place for the note');
  }
  const note = await create(STORES.notes, { courseId: course.id, annotationId: annotation.id, body: text });
  return { note, annotation, createdAnnotation };
}

/**
 * Soft delete of a note; its annotation goes too when it has no colour and
 * nothing else on it. Returns what `restoreNote` needs.
 */
export async function deleteNote(lesson, noteId) {
  const note = await get(STORES.notes, noteId);
  if (!note) throw new Error('note not found');
  const annotation = await ownAnnotation(lesson, note.annotationId);
  await remove(STORES.notes, note.id);
  let annotationDeleted = false;
  if (!COLORS.includes(annotation.color)) {
    const left = await annotationDependents(annotation.id);
    if (!left.notes && !left.threads && !left.subtopics) {
      await remove(STORES.annotations, annotation.id);
      annotationDeleted = true;
    }
  }
  return { noteId: note.id, annotationId: annotation.id, annotationDeleted };
}

/**
 * Undo a delete ("Върни"). T018-D6: the annotation is brought back too when it
 * went since (the eraser on the mark after "Изтрий"): as a place with a note
 * only. Returns { annotationRestored } (the frame must reload its marks).
 */
export async function restoreNote(lesson, { noteId, annotationId, annotationDeleted }) {
  await ownAnnotation(lesson, annotationId, { includeDeleted: true });
  let annotationRestored = false;
  if (annotationDeleted) { await restore(STORES.annotations, annotationId); annotationRestored = true; }
  if (await reviveAnnotation(lesson, annotationId)) annotationRestored = true;
  await restore(STORES.notes, noteId);
  return { annotationRestored };
}

// --- T018-D3: the last words before the page goes ---------------------------------
// When the page is hidden / unloaded the text of an open note is saved, but an
// IndexedDB write begun in `pagehide` may not finish before the page dies (a
// reload, Android killing Chrome in the background). So the text is also put,
// synchronously, into localStorage (same origin as the database; the lesson
// runs in an opaque origin and cannot read it) and written into the database at
// the next start (`flushPendingNote`). Removed once the database has it.
// T070-D3: one key PER NOTE / DRAFT (`lrn-note-pending:<place>`): a save of
// another note, in this tab or another, never drops a copy that is not its own.
// The single key of 0.14.1–0.14.2 (`lrn-note-pending`) is still read at start.
// T070-D2: an existing note emptied when the page goes is kept as such (an
// empty body) and, at the next start, deleted like a note closed empty — a soft
// delete, offered back with "Върни" when its lesson is opened (`takeEmptiedNote`);
// never an empty live note, never the old text lost without a way back.
const PENDING_PREFIX = 'lrn-note-pending:';
const LEGACY_KEY = 'lrn-note-pending';
const EMPTIED_KEY = 'lrn-note-emptied'; // the single key of 0.14.3–0.15.0: still read
const EMPTIED_PREFIX = 'lrn-note-emptied:'; // T072-D1: one key per emptied note
const WEEK_MS = 7 * 864e5;

/** The place a kept copy belongs to: a note, a mark, or a selection of a lesson. */
function placeOf(lessonId, draft) {
  if (!draft || typeof draft !== 'object') return null;
  if (typeof draft.noteId === 'string' && draft.noteId) return `n:${draft.noteId}`;
  if (typeof draft.annotationId === 'string' && draft.annotationId) return `a:${draft.annotationId}`;
  // T026-D3: a new note on selected text of a topic (🌱) of this lesson.
  const tp = draft.target?.type === 'subtopic' && typeof draft.target.id === 'string' ? draft.selector?.position : null;
  if (Number.isInteger(tp?.start) && Number.isInteger(tp?.end)) return `t:${lessonId}:${draft.target.id}:${tp.start}-${tp.end}`;
  const p = draft.selection?.position;
  if (Number.isInteger(p?.start) && Number.isInteger(p?.end)) return `s:${lessonId}:${p.start}-${p.end}`;
  return null;
}
const storage = () => { try { return window.localStorage; } catch { return null; } };
/** Every kept copy: [{ key, kept }] (a broken one has kept: null). */
function keptCopies() {
  const ls = storage();
  if (!ls) return [];
  const out = [];
  try {
    for (let i = 0; i < ls.length; i++) {
      const key = ls.key(i);
      if (key !== LEGACY_KEY && !key?.startsWith(PENDING_PREFIX)) continue;
      let kept = null;
      try { kept = JSON.parse(ls.getItem(key) || 'null'); } catch { kept = null; }
      out.push({ key, kept: kept && typeof kept === 'object' ? kept : null });
    }
  } catch { /* unavailable */ }
  // T072-D3: by the time each copy was kept, the oldest first — when two keys
  // hold one place (the 0.14.2 single key and "n:", or "s:" of a new note and
  // "n:" of the note made there), the newest text is written last and stays.
  const at = (c) => (Number.isFinite(Number(c.kept?.at)) ? Number(c.kept.at) : 0);
  out.sort((a, b) => at(a) - at(b) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return out;
}
const removeKey = (key) => { try { storage()?.removeItem(key); } catch { /* */ } };

/** Keep the text of an open note synchronously (pagehide / visibilitychange / beforeunload). */
export function keepPendingNote({ courseId, lessonId, draft, body }) {
  const place = placeOf(lessonId, draft);
  if (!place) return;
  try {
    storage()?.setItem(PENDING_PREFIX + place, JSON.stringify({ courseId, lessonId, draft, body: clip(body), at: Date.now() }));
  } catch { /* storage full / unavailable: the async save is all there is */ }
}

/**
 * The database has this text: the kept copies of THESE places (`drafts`: the
 * draft and the note it became) are not needed — when it is the same text, or
 * it was kept before this save began (`since`, ms). Copies of other notes stay.
 */
export function dropPendingNote({ lessonId, drafts = [], body, since } = {}) {
  const places = new Set(drafts.map((d) => placeOf(lessonId, d)).filter(Boolean));
  if (!places.size) return;
  for (const { key, kept } of keptCopies()) {
    if (!kept) continue;
    if (!places.has(placeOf(kept.lessonId, kept.draft))) continue;
    if (body === undefined || kept.body === clip(body) || (Number.isFinite(since) && Number(kept.at) <= since)) removeKey(key);
  }
}

/**
 * At start: every text kept at a pagehide goes into its note (only a note of a
 * known lesson; nothing here comes from the lesson). Returns the saved notes.
 * @param {{ getCourse: Function, getLesson: Function }} db
 */
let flushRun = null;
export function flushPendingNote(db) {
  flushRun = (async () => {
    const out = [];
    for (const { key, kept } of keptCopies()) {
      try {
        const note = kept ? await writeKept(db, kept) : null;
        if (note) out.push(note);
      } catch (err) {
        console.warn('Cannot write the kept note:', err?.message || err);
      } finally {
        removeKey(key);
      }
    }
    return out;
  })();
  return flushRun;
}
async function writeKept({ getCourse, getLesson }, kept) {
  const { courseId, lessonId, draft, body } = kept;
  if (typeof body !== 'string' || !draft || typeof draft !== 'object') return null;
  const lesson = typeof lessonId === 'string' ? await getLesson(lessonId, { includeDeleted: true }) : null;
  const course = typeof courseId === 'string' ? await getCourse(courseId, { includeDeleted: true }) : null;
  if (!lesson || !course) return null;
  if (!draft.noteId && !body.trim()) return null; // an empty new note is not kept
  if (draft.noteId) {
    const note = await get(STORES.notes, draft.noteId, { includeDeleted: true });
    if (!note) return null;
    if (note.body === body) return note; // nothing to write
    if (!body.trim()) {
      // T070-D2: emptied, then the page went: as a note closed empty — deleted, with "Върни".
      if (note.deleted) return null;
      const entry = await deleteNote(lesson, note.id);
      try { storage()?.setItem(EMPTIED_PREFIX + note.id, JSON.stringify({ lessonId: lesson.id, entry, at: Date.now() })); } catch { /* */ }
      return null;
    }
  }
  if (!draft.noteId && !draft.annotationId && draft.target?.type === 'subtopic') return writeKeptTopicNote(course, lesson, draft, body);
  let target = draft;
  if (draft.selection && !draft.noteId && !draft.annotationId) {
    // The async save of the page may have made the note already: write in it, never a second one.
    const p = draft.selection.position;
    const same = (await lessonAnnotations(lesson)).find((a) => a.selector?.position?.start === p?.start
      && a.selector?.position?.end === p?.end && a.selector?.quote?.exact === draft.selection.quote?.exact);
    if (same) target = { annotationId: same.id };
  }
  const { note } = await saveNote({ course, lesson, draft: target, body });
  return note;
}

/**
 * T026-D3: a new note on selected text of a topic, kept when the page went.
 * Only a topic of this lesson; the async save of the page may have made the
 * note already (same place in the same topic): it is written in, never a second one.
 */
async function writeKeptTopicNote(course, lesson, draft, body) {
  const topic = await ownTopic(lesson, draft.target.id);
  const sel = draft.selector;
  if (typeof sel?.quote?.exact !== 'string' || !sel.quote.exact) return null;
  const p = sel.position;
  const same = (await annotationsFor({ type: 'subtopic', id: topic.id })).filter((a) => a.selector?.position?.start === p.start
    && a.selector?.position?.end === p.end && a.selector?.quote?.exact === sel.quote.exact);
  for (const a of same) {
    const note = (await byIndex(STORES.notes, 'by_annotation', a.id)).sort((x, y) => (x.id < y.id ? -1 : 1))[0];
    if (note) return note.body === body ? note : update(STORES.notes, note.id, { body: clip(body) });
  }
  const annotation = same[0] || await annotateDocument({ course, target: { type: 'subtopic', id: topic.id }, selector: sel, version: draft.version ?? null });
  return createNote({ annotationId: annotation.id, body: clip(body), courseId: course.id, lessonId: lesson.id, topicId: topic.id });
}

/**
 * T070-D2 / T072-D1: the notes emptied when the page went and deleted at this
 * start, for `lessonId` (each once): the entries for "Върни" (restoreNote),
 * oldest first; [] if none. Entries older than a week are dropped.
 */
export async function takeEmptiedNotes(lessonId) {
  if (flushRun) await flushRun;
  const ls = storage();
  if (!ls) return [];
  const found = [];
  try {
    const names = [];
    for (let i = 0; i < ls.length; i++) {
      const key = ls.key(i);
      if (key === EMPTIED_KEY || key?.startsWith(EMPTIED_PREFIX)) names.push(key);
    }
    for (const key of names) {
      let kept = null;
      try { kept = JSON.parse(ls.getItem(key) || 'null'); } catch { kept = null; }
      if (!kept || typeof kept !== 'object' || !(Date.now() - Number(kept.at) < WEEK_MS)) { removeKey(key); continue; }
      if (kept.lessonId !== lessonId) continue;
      removeKey(key);
      if (!kept.entry || typeof kept.entry.noteId !== 'string') continue;
      if (found.some((f) => f.entry.noteId === kept.entry.noteId)) continue;
      found.push({ at: Number(kept.at), entry: kept.entry });
    }
  } catch { /* unavailable */ }
  return found.sort((a, b) => a.at - b.at).map((f) => f.entry);
}

/**
 * The note at a selection (one note per place, D-045): the note whose place in
 * the text now overlaps the selection most, or null. `places` are the
 * annotations of the frame with `anchoredStart` / `anchoredEnd` (this text).
 * @param {{ position: {start, end} }} selection
 * @param {{ note, annotation }[]} notes
 */
export function noteAtSelection(selection, notes) {
  const p = selection?.position;
  if (!p) return null;
  let best = null;
  let bestOverlap = 0;
  for (const item of notes) {
    const a = item.annotation;
    if (a.anchorState === 'orphan' || !Number.isInteger(a.anchoredStart) || !Number.isInteger(a.anchoredEnd)) continue;
    const overlap = Math.min(p.end, a.anchoredEnd) - Math.max(p.start, a.anchoredStart);
    if (overlap > bestOverlap) { best = item; bestOverlap = overlap; }
  }
  return best;
}

/** A mark (with a colour) at exactly the selected place: the new note goes on it. */
export function markAtSelection(selection, annotations) {
  const p = selection?.position;
  if (!p) return null;
  return annotations.find((a) => COLORS.includes(a.color) && a.anchorState !== 'orphan'
    && a.anchoredStart === p.start && a.anchoredEnd === p.end) || null;
}
