// L1 language knowledge base. Self-contained (node: imports only) so the legacy candidate can inline this file verbatim.
// Records words/phrases/grammar points from chat, serves a due-review list with natural-weave coaching,
// and hot-injects a short review block into i_context. The ledger is a single JSON file under the configured
// language directory; the Koma bridge (tools/lang_bridge) imports/exports Koma device snapshots against it.
// Review touches never bump updated_at, so Koma's last-write-wins merge cannot clobber its own flashcard SRS.
import * as langFs from 'node:fs';
import * as langPath from 'node:path';
import * as langCrypto from 'node:crypto';

export class LangInputError extends Error {}
const langFail = code => { throw new LangInputError(code); };
const langObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export const LANG_FRONTENDS = Object.freeze(['claude_web', 'chatgpt_web', 'here_i_am_app', 'gemini_web', 'antigravity', 'sesame']);
const LANG_OFFSET_MS = 8 * 3600 * 1000;
const LANG_DAY_START_HOUR = 4;
const LANG_LANGUAGES = Object.freeze(['en', 'ja']);
const LANG_KINDS = Object.freeze(['word', 'phrase', 'grammar']);
const LANG_RESULTS = Object.freeze(['used', 'recognized', 'forgot']);
// Leitner-style ladder in days; index is the SRS stage (0..7).
export const LANG_INTERVALS = Object.freeze([1, 2, 4, 7, 15, 30, 60, 120]);
const LANG_LIMITS = Object.freeze({ledger: 8 * 1024 * 1024, entries: 20000, termChars: 120, meaningChars: 2000,
  contextChars: 2000, noteChars: 4000, reviewItems: 20, listItems: 200, contextChars: 600, contextTerms: 6});
const LANG_COACHING = '这些是用户最近记下、需要复习的词句。今天的对话里请自然地用到它们（自己先用出来、或造一个贴合话题的句子），不要明说“我在帮你复习”，也不要搞成生词测验。用户自己用对了记 used，用户认出意思或问起后理解了记 recognized，用户想不起来或理解错记 forgot；聊天结束或告一段落时调用一次 lang_review_log 汇总。没有把握就不记。';
const langReadOnly = {readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false};
const langWrite = {readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false};

export const LANG_TOOLS = Object.freeze([
  {name: 'lang_log', requiredScope: 'i.write',
    description: '语言知识库：记录/修改/撤销/列出聊天中遇到的生词、短语和语法点。action=add 需要 term（原形，英语小写短语如 take care of），可选 language（en/ja，默认 en）、kind（word/phrase/grammar，默认 word）、meaning（中文释义）、context（当时聊天原句）、note（用法备注）。同词重复 add 视为再次遇到，不会重复建卡。用户说“记一下这个词”时调用；update/void 需要 term+language 定位。list 支持 language/kind 过滤。',
    inputSchema: {type: 'object', properties: {
      action: {type: 'string', enum: ['add', 'update', 'void', 'list']},
      term: {type: 'string', minLength: 1, maxLength: 120},
      language: {type: 'string', enum: ['en', 'ja']},
      kind: {type: 'string', enum: ['word', 'phrase', 'grammar']},
      meaning: {type: 'string', maxLength: 2000},
      context: {type: 'string', maxLength: 2000},
      note: {type: 'string', maxLength: 4000},
      limit: {type: 'integer', minimum: 1, maximum: 200},
    }, required: ['action'], additionalProperties: false}, annotations: langWrite},
  {name: 'lang_review', requiredScope: 'i.read',
    description: '读取今天到期的复习词句和新记未复习的词句，附自然带入的复习指引。会话开始或用户问“今天复习什么”时调用。' + LANG_COACHING,
    inputSchema: {type: 'object', properties: {
      language: {type: 'string', enum: ['en', 'ja']},
      limit: {type: 'integer', minimum: 1, maximum: 20},
      include_new: {type: 'boolean'},
    }, additionalProperties: false}, annotations: langReadOnly},
  {name: 'lang_review_log', requiredScope: 'i.write',
    description: '汇总本轮复习结果并更新复习排期。results 每项 {term, language(默认 en), result}，result 只能是 used（用户自己用对）/recognized（认出或讲解后理解）/forgot（想不起或理解错）。一次最多 20 项；只记本次对话真实发生的，不编造。',
    inputSchema: {type: 'object', properties: {
      results: {type: 'array', minItems: 1, maxItems: 20, items: {type: 'object', properties: {
        term: {type: 'string', minLength: 1, maxLength: 120},
        language: {type: 'string', enum: ['en', 'ja']},
        result: {type: 'string', enum: ['used', 'recognized', 'forgot']},
      }, required: ['term', 'result'], additionalProperties: false}},
    }, required: ['results'], additionalProperties: false}, annotations: langWrite},
]);
export const LANG_TOOL_NAMES = Object.freeze(LANG_TOOLS.map(tool => tool.name));

// ---------- time (+08:00 fixed, 04:00 day boundary like the rest of the life stack) ----------
const langPad = value => String(value).padStart(2, '0');
export const langValidDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(value + 'T00:00:00Z')) && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
export const langDayOf = ms => {
  const d = new Date(ms - LANG_DAY_START_HOUR * 3600 * 1000 + LANG_OFFSET_MS);
  return `${d.getUTCFullYear()}-${langPad(d.getUTCMonth() + 1)}-${langPad(d.getUTCDate())}`;
};
export const langAddDays = (dateStr, delta) => new Date(Date.parse(dateStr + 'T00:00:00Z') + delta * 86400000).toISOString().slice(0, 10);
// Koma writes UTC ISO with +00:00; keep the same shape so string ordering stays sane across devices.
const langIso = ms => new Date(ms).toISOString().replace('Z', '+00:00');
const langTs = value => { const t = Date.parse(typeof value === 'string' ? value : ''); return Number.isFinite(t) ? t : 0; };
const langClip = (text, max) => { const chars = [...String(text ?? '')]; return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : chars.join(''); };

// ---------- config & path safety (same contract as study/watchout) ----------
function langSameRoot(a, b) { return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b; }
export function loadLangConfig(stateDir) {
  let text;
  try { text = langFs.readFileSync(langPath.resolve(stateDir, 'lang.json'), 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw new Error('lang_config_invalid'); }
  try {
    const value = JSON.parse(text.replace(/^\uFEFF/, ''));
    if (!langObject(value) || Object.keys(value).length !== 2 || value.format !== 'lang-v1'
      || typeof value.lang_dir !== 'string' || !langPath.isAbsolute(value.lang_dir)
      || langPath.resolve(value.lang_dir) !== value.lang_dir || value.lang_dir.includes('\0')) throw new Error();
    return {format: value.format, lang_dir: value.lang_dir};
  } catch { throw new Error('lang_config_invalid'); }
}
function langRoot(root) {
  let stat;
  try { stat = langFs.lstatSync(root); } catch { langFail('lang_dir_unavailable'); }
  if (stat.isSymbolicLink() || !stat.isDirectory()) langFail('lang_path_forbidden');
  let real;
  try { real = langFs.realpathSync.native(root); } catch { langFail('lang_dir_unavailable'); }
  if (!langSameRoot(real, root)) langFail('lang_path_forbidden');
  return real;
}

// ---------- ledger store (single JSON file, atomic temp+rename, 0600) ----------
const langEmptyDoc = () => ({format: 'lang-ledger-v1', revision: 0, entries: [], bookmark_tombstones: {}, knowledge_note_tombstones: {}});
export function openLangStore(langDir) {
  if (typeof langDir !== 'string' || !langPath.isAbsolute(langDir)) throw new Error('invalid_lang_configuration');
  langRoot(langDir);
  const file = langPath.join(langDir, 'ledger.json');
  function load() {
    langRoot(langDir);
    let stat;
    try { stat = langFs.lstatSync(file); } catch (error) { if (error.code === 'ENOENT') return langEmptyDoc(); langFail('lang_dir_unavailable'); }
    if (stat.isSymbolicLink() || !stat.isFile()) langFail('lang_path_forbidden');
    if (stat.size > LANG_LIMITS.ledger) langFail('lang_ledger_too_large');
    let value;
    try { value = JSON.parse(langFs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { langFail('lang_ledger_invalid'); }
    if (!langObject(value) || value.format !== 'lang-ledger-v1' || !Array.isArray(value.entries)) langFail('lang_ledger_invalid');
    if (value.entries.length > LANG_LIMITS.entries) langFail('lang_ledger_too_large');
    return {...langEmptyDoc(), ...value,
      bookmark_tombstones: langObject(value.bookmark_tombstones) ? value.bookmark_tombstones : {},
      knowledge_note_tombstones: langObject(value.knowledge_note_tombstones) ? value.knowledge_note_tombstones : {}};
  }
  function save(doc) {
    langRoot(langDir);
    if (!langObject(doc) || doc.format !== 'lang-ledger-v1' || !Array.isArray(doc.entries)) langFail('lang_ledger_invalid');
    if (doc.entries.length > LANG_LIMITS.entries) langFail('lang_ledger_too_large');
    const next = {...doc, revision: (Number.isSafeInteger(doc.revision) ? doc.revision : 0) + 1};
    const tmp = file + '.' + langCrypto.randomBytes(4).toString('hex') + '.tmp';
    try {
      langFs.writeFileSync(tmp, JSON.stringify(next, null, 1) + '\n', {mode: 0o600, flag: 'wx'});
      langFs.renameSync(tmp, file);
    } catch { try { langFs.rmSync(tmp, {force: true}); } catch {} langFail('lang_ledger_write_failed'); }
    return next;
  }
  return {root: langDir, file, load, save};
}

// ---------- entries ----------
const langTerm = value => {
  if (typeof value !== 'string' || /[\0-\x1f\x7f]/.test(value)) langFail('invalid_lang_term');
  const term = value.trim().replace(/\s+/g, ' ');
  if (!term || [...term].length > LANG_LIMITS.termChars) langFail('invalid_lang_term');
  return term;
};
const langLanguage = value => {
  if (value === undefined) return 'en';
  if (!LANG_LANGUAGES.includes(value)) langFail('invalid_lang_language');
  return value;
};
const langKind = value => {
  if (value === undefined) return undefined;
  if (!LANG_KINDS.includes(value)) langFail('invalid_lang_kind');
  return value;
};
const langText = (value, max, code) => {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || /[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value) || [...value].length > max) langFail(code);
  return value;
};
export const langKeyOf = (language, term) => `${language}:${term}`;
const langFind = (doc, key) => doc.entries.find(entry => langObject(entry) && entry.key === key);
const langActive = entry => langObject(entry) && !entry.deleted_at;
const langProjection = entry => ({term: entry.term, language: entry.language, kind: entry.kind,
  meaning: entry.meaning ?? '', context: entry.context ?? '', note: entry.note ?? '', source: entry.source ?? 'chat',
  stage: entry.srs?.stage ?? 0, due: entry.srs?.due ?? null, reviews: entry.srs?.reviews ?? 0,
  encounters: entry.encounters ?? 1, created_at: entry.created_at ?? null, updated_at: entry.updated_at ?? null});

function langNewEntry({term, language, kind, meaning, context, note}, nowMs) {
  const stamp = langIso(nowMs), today = langDayOf(nowMs);
  return {key: langKeyOf(language, term), language, term, kind: kind ?? (/\s/.test(term) ? 'phrase' : 'word'),
    meaning: meaning ?? '', context: context ?? '', note: note ?? '', source: 'chat',
    created_at: stamp, updated_at: stamp, deleted_at: null, encounters: 1,
    srs: {stage: 0, due: today, reviews: 0, lapses: 0, last_result: null, last_reviewed_at: null}, koma: null};
}
function langApplyResult(entry, result, nowMs) {
  const today = langDayOf(nowMs), srs = entry.srs ?? {stage: 0, due: today, reviews: 0, lapses: 0};
  const stage = result === 'forgot' ? 0 : Math.min(LANG_INTERVALS.length - 1, srs.stage + (result === 'used' ? 2 : 1));
  entry.srs = {stage, due: langAddDays(today, LANG_INTERVALS[stage]), reviews: (srs.reviews ?? 0) + 1,
    lapses: (srs.lapses ?? 0) + (result === 'forgot' ? 1 : 0), last_result: result, last_reviewed_at: langIso(nowMs)};
  // updated_at intentionally untouched: review progress must not win Koma's LWW merge.
  return entry;
}
function langReviewSelection(doc, today, {language, limit, includeNew}) {
  const active = doc.entries.filter(entry => langActive(entry) && (language === undefined || entry.language === language));
  const due = active.filter(entry => (entry.srs?.reviews ?? 0) > 0 && langValidDate(entry.srs?.due) && entry.srs.due <= today)
    .sort((a, b) => a.srs.due.localeCompare(b.srs.due) || (b.encounters ?? 1) - (a.encounters ?? 1));
  const fresh = active.filter(entry => (entry.srs?.reviews ?? 0) === 0)
    .sort((a, b) => langTs(b.created_at) - langTs(a.created_at));
  const pickedDue = due.slice(0, limit);
  const pickedNew = includeNew ? fresh.slice(0, Math.max(0, limit - pickedDue.length)) : [];
  return {due: pickedDue, fresh: pickedNew, dueTotal: due.length, newTotal: fresh.length, activeTotal: active.length};
}

// ---------- Koma device-snapshot exchange (schema 1, see koma backend/app/study/github_sync.py) ----------
const langCanonical = value => {
  if (Array.isArray(value)) return '[' + value.map(langCanonical).join(',') + ']';
  if (langObject(value)) return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + langCanonical(value[key])).join(',') + '}';
  return JSON.stringify(value);
};
export function langSnapshotFingerprint(snap) {
  const payload = {};
  for (const key of ['bookmarks', 'bookmark_tombstones', 'knowledge_notes', 'knowledge_note_tombstones', 'grammar_progress']) {
    const fallback = key.endsWith('tombstones') ? {} : [];
    payload[key] = snap?.[key] ?? fallback;
  }
  return langCanonical(payload);
}
const langNoteId = (language, title) => langCrypto.createHash('sha1').update(`${language}:${title}`).digest('hex').slice(0, 12);
const langMergeTombstones = (target, incoming) => {
  if (!langObject(incoming)) return;
  for (const [key, ts] of Object.entries(incoming)) {
    if (typeof key === 'string' && key && typeof ts === 'string' && langTs(ts) > langTs(target[key] ?? '')) target[key] = ts;
  }
};
// Merge one remote Koma snapshot into the ledger doc (in place). Last-write-wins by parsed timestamp.
export function langMergeKomaSnapshot(doc, snap) {
  if (!langObject(snap)) return {bookmarks: 0, notes: 0, deleted: 0};
  const stats = {bookmarks: 0, notes: 0, deleted: 0};
  langMergeTombstones(doc.bookmark_tombstones, snap.bookmark_tombstones);
  langMergeTombstones(doc.knowledge_note_tombstones, snap.knowledge_note_tombstones);
  const remove = (entry, ts) => {
    if (entry && !entry.deleted_at && langTs(entry.updated_at || entry.created_at) <= langTs(ts)) { entry.deleted_at = ts; stats.deleted++; }
  };
  for (const [key, ts] of Object.entries(doc.bookmark_tombstones)) remove(langFind(doc, key), ts);
  for (const [noteId, ts] of Object.entries(doc.knowledge_note_tombstones)) {
    remove(doc.entries.find(entry => langObject(entry) && entry.koma?.note_id === noteId), ts);
  }
  const upsert = (incoming, build) => {
    const existing = langFind(doc, incoming.key);
    if (!existing) { doc.entries.push(build()); stats[incoming.kind === 'grammar' ? 'notes' : 'bookmarks']++; return; }
    if (langTs(incoming.updated_at) > langTs(existing.updated_at || existing.created_at)) {
      const merged = {...build(), created_at: existing.created_at ?? incoming.created_at, encounters: existing.encounters ?? 1,
        srs: existing.srs, source: existing.source};
      Object.assign(existing, merged);
      stats[incoming.kind === 'grammar' ? 'notes' : 'bookmarks']++;
    }
  };
  for (const rec of Array.isArray(snap.bookmarks) ? snap.bookmarks : []) {
    if (!langObject(rec) || typeof rec.surface !== 'string' || !rec.surface.trim() || !LANG_LANGUAGES.includes(rec.language)) continue;
    const term = rec.surface.trim().replace(/\s+/g, ' '), key = langKeyOf(rec.language, term);
    const tomb = doc.bookmark_tombstones[key];
    if (tomb && langTs(rec.updated_at || rec.created_at) <= langTs(tomb)) continue;
    const updated = typeof rec.updated_at === 'string' && rec.updated_at ? rec.updated_at : (rec.created_at ?? '');
    upsert({key, updated_at: updated, kind: 'word'}, () => ({key, language: rec.language, term,
      kind: /\s/.test(term) ? 'phrase' : 'word', meaning: rec.meaning ?? '', context: rec.cue_text ?? '', note: rec.usage_note ?? '',
      source: 'koma', created_at: rec.created_at ?? updated, updated_at: updated, deleted_at: null, encounters: 1,
      srs: {stage: Math.min(LANG_INTERVALS.length - 1, Math.max(0, Number(rec.srs_reps) || 0)),
        due: langValidDate(String(rec.next_review_at ?? '').slice(0, 10)) ? String(rec.next_review_at).slice(0, 10) : langDayOf(Date.now()),
        reviews: Number(rec.srs_reps) || 0, lapses: 0, last_result: null, last_reviewed_at: rec.last_reviewed_at || null},
      koma: {reading: rec.reading ?? '', context_surface: rec.context_surface ?? '', srs_reps: Number(rec.srs_reps) || 0,
        srs_interval_days: Number(rec.srs_interval_days) || 0, srs_ease: Number(rec.srs_ease) || 2.5,
        next_review_at: rec.next_review_at ?? '', last_reviewed_at: rec.last_reviewed_at ?? '',
        created_at: rec.created_at ?? '', updated_at: updated}}));
  }
  for (const rec of Array.isArray(snap.knowledge_notes) ? snap.knowledge_notes : []) {
    if (!langObject(rec) || typeof rec.title !== 'string' || !rec.title.trim() || !LANG_LANGUAGES.includes(rec.language)) continue;
    const term = rec.title.trim().replace(/\s+/g, ' '), key = langKeyOf(rec.language, term);
    const noteId = typeof rec.note_id === 'string' && rec.note_id ? rec.note_id : langNoteId(rec.language, term);
    const tomb = doc.knowledge_note_tombstones[noteId];
    if (tomb && langTs(rec.updated_at) <= langTs(tomb)) continue;
    const examples = Array.isArray(rec.examples) ? rec.examples.filter(ex => langObject(ex) && typeof ex.text === 'string' && ex.text) : [];
    upsert({key, updated_at: rec.updated_at ?? '', kind: 'grammar'}, () => ({key, language: rec.language, term, kind: 'grammar',
      meaning: rec.summary ?? '', context: examples[0]?.text ?? '', note: '', source: 'koma',
      created_at: rec.updated_at ?? '', updated_at: rec.updated_at ?? '', deleted_at: null, encounters: 1,
      srs: {stage: 0, due: langDayOf(Date.now()), reviews: 0, lapses: 0, last_result: null, last_reviewed_at: null},
      koma: {note_id: noteId, examples, updated_at: rec.updated_at ?? ''}}));
  }
  // grammar_progress (cluster mastery) is intentionally not imported in v1; grammar points live in knowledge_notes.
  return stats;
}
// Build our own device snapshot from the ledger. Only chat-born entries (or chat-edited Koma entries) are exported;
// untouched Koma entries are never echoed back, and Koma SRS fields pass through unchanged on edited entries.
export function langBuildKomaSnapshot(doc, {deviceId, deviceName, nowMs = Date.now()}) {
  const bookmarks = [], notes = [];
  const bmTomb = {...doc.bookmark_tombstones}, noteTomb = {...doc.knowledge_note_tombstones};
  const exportable = entry => langActive(entry) && (entry.source === 'chat'
    || (entry.koma && langTs(entry.updated_at) > langTs(entry.koma.updated_at)));
  for (const entry of doc.entries) {
    if (!langObject(entry)) continue;
    if (entry.deleted_at) {
      if (entry.kind === 'grammar') noteTomb[entry.koma?.note_id ?? langNoteId(entry.language, entry.term)] = entry.deleted_at;
      else bmTomb[entry.key] = entry.deleted_at;
      continue;
    }
    if (!exportable(entry)) continue;
    if (entry.kind === 'grammar') {
      notes.push({note_id: entry.koma?.note_id ?? langNoteId(entry.language, entry.term), language: entry.language,
        title: entry.term, summary: entry.meaning ?? '',
        examples: entry.koma?.examples ?? (entry.context ? [{text: entry.context, translation: '', source_title: ''}] : []),
        updated_at: entry.updated_at});
    } else {
      const k = entry.koma;
      bookmarks.push({key: entry.key, language: entry.language, surface: entry.term,
        reading: k?.reading ?? '', meaning: entry.meaning ?? '', cue_text: entry.context ?? '',
        context_surface: k?.context_surface ?? '', usage_note: entry.note ?? '',
        created_at: k?.created_at || entry.created_at,
        srs_reps: k ? k.srs_reps : (entry.srs?.reviews ?? 0),
        srs_interval_days: k ? k.srs_interval_days : LANG_INTERVALS[entry.srs?.stage ?? 0],
        srs_ease: k ? k.srs_ease : 2.5,
        next_review_at: k ? k.next_review_at : `${entry.srs?.due ?? langDayOf(nowMs)}T00:00:00+08:00`,
        last_reviewed_at: k ? k.last_reviewed_at : (entry.srs?.last_reviewed_at ?? ''),
        updated_at: entry.updated_at});
    }
  }
  return {schema: 1, device_id: deviceId, device_name: deviceName, generated_at: langIso(nowMs),
    bookmarks: bookmarks.sort((a, b) => a.key.localeCompare(b.key)), bookmark_tombstones: bmTomb,
    knowledge_notes: notes.sort((a, b) => a.note_id.localeCompare(b.note_id)), knowledge_note_tombstones: noteTomb,
    grammar_progress: []};
}

// ---------- domain tools ----------
export function createLangTools({stateDir, now = () => Date.now(), mapError = error => error, onChange = () => {}}) {
  const config = loadLangConfig(stateDir);
  if (!config) return null;
  const store = openLangStore(config.lang_dir);
  const today = () => langDayOf(now());
  // K1: every ledger mutation notifies the hub so the lang->Koma device snapshot
  // stays fresh without a scheduled bridge. Best-effort: never fail the lang tool.
  const saveLog = doc => { store.save(doc); try { onChange(); } catch { /* publish is best-effort */ } };

  function langLog(args = {}) {
    if (!langObject(args)) langFail('invalid_request');
    const allowed = ['action', 'term', 'language', 'kind', 'meaning', 'context', 'note', 'limit'];
    if (Object.keys(args).some(key => !allowed.includes(key))) langFail('invalid_request');
    const action = args.action;
    if (!['add', 'update', 'void', 'list'].includes(action)) langFail('invalid_lang_action');
    const doc = store.load();
    if (action === 'list') {
      if (args.term !== undefined || args.meaning !== undefined || args.context !== undefined || args.note !== undefined) langFail('invalid_request');
      const language = args.language === undefined ? undefined : langLanguage(args.language);
      const kind = langKind(args.kind);
      const limit = args.limit === undefined ? 50 : args.limit;
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > LANG_LIMITS.listItems) langFail('invalid_lang_limit');
      const items = doc.entries.filter(entry => langActive(entry)
        && (language === undefined || entry.language === language) && (kind === undefined || entry.kind === kind))
        .sort((a, b) => langTs(b.updated_at) - langTs(a.updated_at)).slice(0, limit).map(langProjection);
      return {today: today(), total: doc.entries.filter(langActive).length, items};
    }
    const term = langTerm(args.term), language = langLanguage(args.language), key = langKeyOf(language, term);
    const meaning = langText(args.meaning, LANG_LIMITS.meaningChars, 'invalid_lang_meaning');
    const context = langText(args.context, LANG_LIMITS.contextChars, 'invalid_lang_context');
    const note = langText(args.note, LANG_LIMITS.noteChars, 'invalid_lang_note');
    const kind = langKind(args.kind);
    const existing = langFind(doc, key);
    const stamp = langIso(now());
    if (action === 'add') {
      if (existing && !existing.deleted_at) {
        existing.encounters = (existing.encounters ?? 1) + 1;
        let changed = false;
        for (const [field, value] of [['meaning', meaning], ['context', context], ['note', note]]) {
          if (value !== undefined && value !== existing[field]) { existing[field] = value; changed = true; }
        }
        if (kind !== undefined && kind !== existing.kind) { existing.kind = kind; changed = true; }
        if (changed) existing.updated_at = stamp;
        saveLog(doc);
        return {added: false, reencounter: true, entry: langProjection(existing)};
      }
      const entry = langNewEntry({term, language, kind, meaning, context, note}, now());
      if (existing) {
        Object.assign(existing, entry, {created_at: existing.created_at ?? entry.created_at,
          encounters: (existing.encounters ?? 0) + 1, srs: existing.srs ?? entry.srs, koma: existing.koma ?? null});
        saveLog(doc);
        return {added: true, revived: true, entry: langProjection(existing)};
      }
      doc.entries.push(entry);
      saveLog(doc);
      return {added: true, entry: langProjection(entry)};
    }
    if (!existing || existing.deleted_at) langFail('lang_entry_not_found');
    if (action === 'void') {
      existing.deleted_at = stamp; existing.updated_at = stamp;
      saveLog(doc);
      return {voided: true, term, language};
    }
    if (meaning === undefined && context === undefined && note === undefined && kind === undefined) langFail('invalid_lang_update');
    for (const [field, value] of [['meaning', meaning], ['context', context], ['note', note], ['kind', kind]]) {
      if (value !== undefined) existing[field] = value;
    }
    existing.updated_at = stamp;
    saveLog(doc);
    return {updated: true, entry: langProjection(existing)};
  }

  function langReview(args = {}) {
    if (!langObject(args) || Object.keys(args).some(key => !['language', 'limit', 'include_new'].includes(key))) langFail('invalid_request');
    const language = args.language === undefined ? undefined : langLanguage(args.language);
    const limit = args.limit === undefined ? 8 : args.limit;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > LANG_LIMITS.reviewItems) langFail('invalid_lang_limit');
    if (args.include_new !== undefined && typeof args.include_new !== 'boolean') langFail('invalid_request');
    const doc = store.load(), day = today();
    const picked = langReviewSelection(doc, day, {language, limit, includeNew: args.include_new !== false});
    return {today: day, due: picked.due.map(langProjection), new: picked.fresh.map(langProjection),
      counts: {due_total: picked.dueTotal, new_total: picked.newTotal, active_total: picked.activeTotal},
      coaching: picked.due.length || picked.fresh.length ? LANG_COACHING : null};
  }

  function langReviewLog(args = {}) {
    if (!langObject(args) || Object.keys(args).some(key => key !== 'results') || !Array.isArray(args.results)
      || args.results.length < 1 || args.results.length > LANG_LIMITS.reviewItems) langFail('invalid_lang_results');
    const doc = store.load(), stamp = now(), updated = [];
    for (const item of args.results) {
      if (!langObject(item) || Object.keys(item).some(key => !['term', 'language', 'result'].includes(key))
        || !LANG_RESULTS.includes(item.result)) langFail('invalid_lang_results');
      const term = langTerm(item.term), language = langLanguage(item.language);
      const entry = langFind(doc, langKeyOf(language, term));
      if (!entry || entry.deleted_at) langFail('lang_entry_not_found');
      langApplyResult(entry, item.result, stamp);
      updated.push({term, language, result: item.result, stage: entry.srs.stage, due: entry.srs.due});
    }
    store.save(doc);
    return {today: today(), updated};
  }

  function contextBlock() {
    const doc = store.load(), day = today();
    const picked = langReviewSelection(doc, day, {language: undefined, limit: LANG_LIMITS.contextTerms, includeNew: true});
    const items = [...picked.due, ...picked.fresh].slice(0, LANG_LIMITS.contextTerms)
      .map(entry => ({term: entry.term, language: entry.language, kind: entry.kind, meaning: langClip(entry.meaning, 40)}));
    if (!items.length) return null;
    const line = langClip(items.map(item => `${item.term}（${item.meaning || '…'}）`).join('；'), LANG_LIMITS.contextChars);
    return {count: picked.dueTotal + picked.newTotal, items, hint: langClip(`复习词句请自然带入今天的对话，不要明说：${line}。结果用 lang_review_log 记。`, LANG_LIMITS.contextChars)};
  }

  const wrap = fn => async input => { try { return fn(input); } catch (error) { throw mapError(error); } };
  const handlers = {lang_log: wrap(langLog), lang_review: wrap(langReview), lang_review_log: wrap(langReviewLog)};
  const tools = LANG_TOOLS.map(tool => ({...tool}));
  function forFrontend(frontend) {
    if (!LANG_FRONTENDS.includes(frontend)) langFail('lang_frontend_forbidden');
    return {tools: LANG_TOOLS.map(tool => ({...tool})), handlers};
  }
  function attach(frontendHandlers, frontendTools, {frontend} = {}) {
    const scoped = frontend ? forFrontend(frontend) : {tools, handlers};
    Object.assign(frontendHandlers, scoped.handlers);
    frontendTools.push(...scoped.tools);
    const origContext = frontendHandlers.i_context;
    if (typeof origContext === 'function') {
      frontendHandlers.i_context = async input => {
        const result = await origContext(input);
        if (!langObject(result)) return result;
        let block = null;
        try { block = contextBlock(); } catch { block = {error: 'lang_unavailable'}; }
        return block ? {...result, lang_review: block} : result;
      };
    }
  }
  return {config, tools, handlers, forFrontend, contextBlock, attach};
}