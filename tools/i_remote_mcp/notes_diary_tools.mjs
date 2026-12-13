// Watch-out M1 Feishu diary append, undo, and today-list tools over closed lark-cli invocations.
// Self-contained with Node built-in imports only so the candidate builder can inline this module verbatim.
import * as ndCp from 'node:child_process';
import * as ndCrypto from 'node:crypto';
import * as ndFs from 'node:fs';
import * as ndOs from 'node:os';
import * as ndPath from 'node:path';

export class NotesDiaryInputError extends Error {}
const ndFail = code => { throw new NotesDiaryInputError(code); };
const ndObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

const NOTES_DIARY_TIME_ZONE = 'Asia/Shanghai';
const NOTES_DIARY_DAY_START_HOUR = 4;
// Spelled via char code so inlined source never contains replacement-pattern sequences.
const NOTES_DIARY_END = String.fromCharCode(36);
const NOTES_DIARY_TOKEN_RE = /^[A-Za-z0-9_-]{1,128}$/;
const NOTES_DIARY_BLOCK_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const NOTES_DIARY_ENTRY_ID_RE = /^nd_[A-Za-z0-9_-]{4,64}$/;
const NOTES_DIARY_FILE_RE = /^[^/\\\0]{1,80}\/[A-Za-z0-9_-]{1,128}\.md$/;
const NOTES_DIARY_ACTIONS = Object.freeze(['append', 'undo_last', 'list_today']);
const NOTES_DIARY_LIMITS = Object.freeze({
  indexBytes: 16 * 1024 * 1024,
  fileBytes: 4 * 1024 * 1024,
  ledgerBytes: 4 * 1024 * 1024,
  cliStdoutBytes: 16 * 1024 * 1024,
  cliTimeoutMs: 120000,
  ledgerEntries: 200,
  textChars: 4000,
  headingChars: 80,
  folderChars: 100,
  previewChars: 80,
});

export const NOTES_DIARY_TOOLS = Object.freeze([
  {
    name: 'notes_append',
    requiredScope: 'i.write',
    description: '走在路上随口给飞书今日日记追加一段话（日记日以北京时间凌晨 04:00 为界，深夜 04:00 前仍归入前一天日记）。'
      + ' action 默认 append：自动按 HH:mm（及可选单行小标题 heading）格式化追加到今日飞书日记末尾，次日早上补记昨晚/前一天 17:00 后的事但仍写进今日日记时可传 event_date（自动在标题加上 [补记 YYYY-MM-DD]）；若当天尚无日记且已配置 parent_token，会自动在飞书日记文件夹新建标题为「YYYY 年 M 月 D 日」的今日日记并写入，同时立即同步本地日记镜像副本（紧接着调 notes_read / notes_recent 即可读到）；'
      + ' action 为 undo_last 时按记录的飞书块 ID 撤回该日最新一条（或指定 entry_id）经此工具追加的片段（包括自动新建日记的首条片段），绝不覆盖整篇文档；'
      + ' action 为 list_today 时查看该日经此工具追加的记录与可撤回状态。',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [...NOTES_DIARY_ACTIONS],
          description: '操作类型：append（默认，追加一段话）、undo_last（撤回刚追加的一段）、list_today（查看当日经此工具追加的记录）。',
        },
        text: {
          type: 'string',
          maxLength: 4000,
          description: '要追加的正文（1..4000 字，action 为 append 时必填；undo_last / list_today 时勿传）。',
        },
        heading: {
          type: 'string',
          maxLength: 80,
          description: '可选单行小标题（1..80 字，不得含换行），拼在时间后如 ### 14:30 路上随想；不需要时省略。',
        },
        date: {
          type: 'string',
          description: '可选目标日记日期 YYYY-MM-DD，默认按北京时间 04:00 日界计算今日。',
        },
        event_date: {
          type: 'string',
          description: '可选事件实际发生日期 YYYY-MM-DD。当用户在次日早上补记昨晚/前一天 17:00 后的事情、但仍希望写在今天这篇日记里时传入（如昨天日期），标题会自动加上 [补记 YYYY-MM-DD] 标记以便摘要与检索准确归属发生日。',
        },
        entry_id: {
          type: 'string',
          description: '可选记录 ID（nd_ 开头），仅 undo_last 时可指定撤回某条；append 时勿传。',
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
]);
export const NOTES_DIARY_TOOL_NAMES = Object.freeze(NOTES_DIARY_TOOLS.map(tool => tool.name));

const ndConfigKeys = Object.freeze(['format', 'notes_dir', 'diary_folder', 'parent_token', 'cli']);
function ndParseConfigObject(value) {
  if (!ndObject(value)) throw new Error('notes_diary_config_invalid');
  if (Object.keys(value).some(key => !ndConfigKeys.includes(key))) throw new Error('notes_diary_config_invalid');
  if (value.format !== 'notes-diary-v1') throw new Error('notes_diary_config_invalid');
  if (typeof value.notes_dir !== 'string' || !ndPath.isAbsolute(value.notes_dir)
    || ndPath.resolve(value.notes_dir) !== value.notes_dir || /[\0\r\n]/.test(value.notes_dir)) {
    throw new Error('notes_diary_config_invalid');
  }
  if (typeof value.diary_folder !== 'string' || !value.diary_folder.trim()
    || [...value.diary_folder].length > NOTES_DIARY_LIMITS.folderChars || /[\0\r\n]/.test(value.diary_folder)) {
    throw new Error('notes_diary_config_invalid');
  }
  let parentToken = null;
  if (Object.hasOwn(value, 'parent_token') && value.parent_token !== undefined) {
    if (typeof value.parent_token !== 'string' || !NOTES_DIARY_TOKEN_RE.test(value.parent_token)) {
      throw new Error('notes_diary_config_invalid');
    }
    parentToken = value.parent_token;
  }
  let cli = 'lark-cli';
  if (Object.hasOwn(value, 'cli') && value.cli !== undefined) {
    if (typeof value.cli !== 'string' || !value.cli.trim() || value.cli !== value.cli.trim()
      || /[\0\r\n]/.test(value.cli) || /\.(mjs|cjs|js)$/iu.test(value.cli)) {
      throw new Error('notes_diary_config_invalid');
    }
    cli = value.cli;
  }
  return {
    format: 'notes-diary-v1',
    notes_dir: value.notes_dir,
    diary_folder: value.diary_folder.trim(),
    parent_token: parentToken,
    cli,
  };
}

export function loadNotesDiaryConfig(stateDir) {
  if (typeof stateDir !== 'string' || !stateDir || stateDir.includes('\0')) throw new Error('notes_diary_config_invalid');
  let text;
  try { text = ndFs.readFileSync(ndPath.resolve(stateDir, 'notes_diary.json'), 'utf8'); }
  catch (error) { if (error && error.code === 'ENOENT') return null; throw new Error('notes_diary_config_invalid'); }
  let parsed;
  try { parsed = JSON.parse(text.replace(/^\uFEFF/, '')); }
  catch { throw new Error('notes_diary_config_invalid'); }
  return ndParseConfigObject(parsed);
}

// ---------- Time helpers (Asia/Shanghai, 04:00 diary day boundary) ----------
const ndFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: NOTES_DIARY_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
function ndTimeParts(time) {
  return Object.fromEntries(ndFormatter.formatToParts(new Date(time)).map(part => [part.type, part.value]));
}
const ndValidDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(value + 'T00:00:00Z'))
  && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
const ndShiftDay = (date, delta) => {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
};
export function notesDiaryDayOf(time) {
  const p = ndTimeParts(time);
  const date = `${p.year}-${p.month}-${p.day}`;
  return Number(p.hour) < NOTES_DIARY_DAY_START_HOUR ? ndShiftDay(date, -1) : date;
}
export function notesDiaryTitleForDate(targetDate) {
  const [y, m, d] = String(targetDate).split('-').map(Number);
  return `${y} 年 ${m} 月 ${d} 日`;
}
function ndLocalClock(time) {
  const p = ndTimeParts(time);
  return `${p.hour}:${p.minute}`;
}
const ndClip = (text, maxChars) => {
  const chars = [...String(text ?? '').replace(/\s+/g, ' ').trim()];
  return chars.length > maxChars ? chars.slice(0, maxChars).join('') + '…' : chars.join('');
};

// ---------- Filesystem safety (no symlinks/junctions, root confinement, atomic writes) ----------
function ndSamePath(a, b) {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}
function ndCheckPart(part) {
  if (typeof part !== 'string' || !part || part === '.' || part === '..' || /[/\\\0]/.test(part)) {
    ndFail('notes_diary_path_forbidden');
  }
}
function ndRealRoot(root, { allowMissing = false } = {}) {
  let stat;
  try { stat = ndFs.lstatSync(root); }
  catch (error) {
    if (allowMissing && error && error.code === 'ENOENT') return null;
    ndFail('notes_diary_dir_unavailable');
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) ndFail('notes_diary_path_forbidden');
  try { return ndFs.realpathSync.native(root); }
  catch { ndFail('notes_diary_dir_unavailable'); }
}
function ndResolveExistingFile(root, parts, { allowMissingRoot = false } = {}) {
  const realRoot = ndRealRoot(root, { allowMissing: allowMissingRoot });
  if (realRoot === null) return null;
  let current = root, stat;
  for (const part of parts) {
    ndCheckPart(part);
    current = ndPath.join(current, part);
    try { stat = ndFs.lstatSync(current); }
    catch (error) {
      if (error && error.code === 'ENOENT') return null;
      ndFail('notes_diary_dir_unavailable');
    }
    if (stat.isSymbolicLink()) ndFail('notes_diary_path_forbidden');
  }
  if (!stat.isFile()) ndFail('notes_diary_path_forbidden');
  let resolved;
  try { resolved = ndFs.realpathSync.native(current); }
  catch { ndFail('notes_diary_dir_unavailable'); }
  if (!ndSamePath(resolved, ndPath.join(realRoot, ...parts))) ndFail('notes_diary_path_forbidden');
  return current;
}
function ndReadSafeText(root, parts, limit, { allowMissingRoot = false } = {}) {
  const file = ndResolveExistingFile(root, parts, { allowMissingRoot });
  if (file === null) return null;
  let fd;
  try {
    fd = ndFs.openSync(file, 'r');
    const stat = ndFs.fstatSync(fd);
    if (!stat.isFile()) ndFail('notes_diary_path_forbidden');
    if (stat.size > limit) ndFail('notes_diary_file_too_large');
    const bytes = ndFs.readFileSync(fd);
    if (bytes.length > limit) ndFail('notes_diary_file_too_large');
    return bytes.toString('utf8').replace(/^\uFEFF/, '');
  } catch (error) {
    if (error instanceof NotesDiaryInputError) throw error;
    ndFail('notes_diary_dir_unavailable');
  } finally {
    if (fd !== undefined) ndFs.closeSync(fd);
  }
}
function ndEnsureSafeDir(root, dirParts) {
  const realRoot = ndRealRoot(root);
  let current = root;
  const walked = [];
  for (const part of dirParts) {
    ndCheckPart(part);
    current = ndPath.join(current, part);
    walked.push(part);
    let stat = null;
    try { stat = ndFs.lstatSync(current); }
    catch (error) {
      if (!error || error.code !== 'ENOENT') ndFail('notes_diary_dir_unavailable');
    }
    if (stat === null) {
      try { ndFs.mkdirSync(current); stat = ndFs.lstatSync(current); }
      catch { ndFail('notes_diary_write_failed'); }
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) ndFail('notes_diary_path_forbidden');
    let resolved;
    try { resolved = ndFs.realpathSync.native(current); }
    catch { ndFail('notes_diary_dir_unavailable'); }
    if (!ndSamePath(resolved, ndPath.join(realRoot, ...walked))) ndFail('notes_diary_path_forbidden');
  }
  return { dirPath: current, realDir: ndPath.join(realRoot, ...walked) };
}
function ndWriteSafeAtomic(root, parts, content) {
  if (!Array.isArray(parts) || parts.length === 0) ndFail('notes_diary_path_forbidden');
  const fileName = parts[parts.length - 1];
  ndCheckPart(fileName);
  const { dirPath, realDir } = ndEnsureSafeDir(root, parts.slice(0, -1));
  const target = ndPath.join(dirPath, fileName);
  let existing = null;
  try { existing = ndFs.lstatSync(target); }
  catch (error) {
    if (!error || error.code !== 'ENOENT') ndFail('notes_diary_dir_unavailable');
  }
  if (existing !== null) {
    if (existing.isSymbolicLink() || !existing.isFile()) ndFail('notes_diary_path_forbidden');
    let realTarget;
    try { realTarget = ndFs.realpathSync.native(target); }
    catch { ndFail('notes_diary_dir_unavailable'); }
    if (!ndSamePath(realTarget, ndPath.join(realDir, fileName))) ndFail('notes_diary_path_forbidden');
  }
  const temp = ndPath.join(dirPath, `.${fileName}.pending-${process.pid}-${ndCrypto.randomBytes(6).toString('hex')}`);
  try {
    ndFs.writeFileSync(temp, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    ndFs.renameSync(temp, target);
  } catch (error) {
    if (error instanceof NotesDiaryInputError) throw error;
    ndFail('notes_diary_write_failed');
  } finally {
    try { ndFs.unlinkSync(temp); } catch { /* already renamed or absent */ }
  }
}

// ---------- Closed lark-cli builder and subprocess runner ----------
const NOTES_DIARY_CLI_OPS = Object.freeze(['doc_append', 'doc_create', 'doc_block_delete', 'doc_fetch_md', 'doc_fetch_ids', 'folder_list']);

export function buildNotesDiaryCliArgs(operation, params = {}) {
  if (!NOTES_DIARY_CLI_OPS.includes(operation) || !ndObject(params)) ndFail('notes_diary_command_not_allowed');
  if (operation === 'doc_append') {
    if (Object.keys(params).some(k => k !== 'token' && k !== 'content')) ndFail('notes_diary_command_not_allowed');
    const { token, content } = params;
    if (typeof token !== 'string' || !NOTES_DIARY_TOKEN_RE.test(token) || /^[-@]/.test(token)) ndFail('notes_diary_command_not_allowed');
    if (typeof content !== 'string' || !content.length || content.includes('\0')) ndFail('notes_diary_command_not_allowed');
    return {
      args: ['docs', '+update', '--as', 'user', '--doc', token, '--doc-format', 'markdown', '--command', 'append', '--content', '@content.md'],
      content,
    };
  }
  if (operation === 'doc_create') {
    if (Object.keys(params).some(k => !['title', 'parentToken', 'content'].includes(k))) ndFail('notes_diary_command_not_allowed');
    const { title, parentToken, content } = params;
    if (typeof title !== 'string' || !title.trim() || [...title].length > 200 || /^[-@]/.test(title) || /[\r\n\0]/.test(title)) {
      ndFail('notes_diary_command_not_allowed');
    }
    if (parentToken !== undefined && parentToken !== null
      && (typeof parentToken !== 'string' || !NOTES_DIARY_TOKEN_RE.test(parentToken) || /^[-@]/.test(parentToken))) {
      ndFail('notes_diary_command_not_allowed');
    }
    if (content !== undefined && (typeof content !== 'string' || !content.length || content.includes('\0'))) {
      ndFail('notes_diary_command_not_allowed');
    }
    return {
      args: [
        'docs', '+create', '--as', 'user',
        ...(content !== undefined ? ['--doc-format', 'markdown'] : []),
        '--title', title,
        ...(parentToken ? ['--parent-token', parentToken] : []),
        ...(content !== undefined ? ['--content', '@content.md'] : []),
      ],
      content,
    };
  }
  if (operation === 'doc_block_delete') {
    if (Object.keys(params).some(k => !['token', 'firstId', 'lastId'].includes(k))) ndFail('notes_diary_command_not_allowed');
    const { token, firstId, lastId } = params;
    if (typeof token !== 'string' || !NOTES_DIARY_TOKEN_RE.test(token) || /^[-@]/.test(token)) ndFail('notes_diary_command_not_allowed');
    if (typeof firstId !== 'string' || !NOTES_DIARY_BLOCK_ID_RE.test(firstId) || /^[-@]/.test(firstId)) ndFail('notes_diary_command_not_allowed');
    if (lastId !== undefined && lastId !== null
      && (typeof lastId !== 'string' || !NOTES_DIARY_BLOCK_ID_RE.test(lastId) || /^[-@]/.test(lastId))) {
      ndFail('notes_diary_command_not_allowed');
    }
    const rangeArgs = !lastId || firstId === lastId
      ? ['--block-id', firstId]
      : ['--start-block-id', firstId, '--end-block-id', lastId];
    return {
      args: ['docs', '+update', '--as', 'user', '--doc', token, '--command', 'block_delete', ...rangeArgs],
      content: undefined,
    };
  }
  if (operation === 'doc_fetch_ids') {
    if (Object.keys(params).some(k => k !== 'token')) ndFail('notes_diary_command_not_allowed');
    const { token } = params;
    if (typeof token !== 'string' || !NOTES_DIARY_TOKEN_RE.test(token) || /^[-@]/.test(token)) ndFail('notes_diary_command_not_allowed');
    return {
      args: ['docs', '+fetch', '--as', 'user', '--doc', token, '--detail', 'with-ids'],
      content: undefined,
    };
  }
  if (operation === 'folder_list') {
    if (Object.keys(params).some(k => k !== 'folderToken')) ndFail('notes_diary_command_not_allowed');
    const { folderToken } = params;
    if (typeof folderToken !== 'string' || !NOTES_DIARY_TOKEN_RE.test(folderToken) || /^[-@]/.test(folderToken)) {
      ndFail('notes_diary_command_not_allowed');
    }
    return {
      args: ['drive', 'files', 'list', '--as', 'user', '--folder-token', folderToken, '--page-size', '200', '--format', 'json'],
      content: undefined,
    };
  }
  if (Object.keys(params).some(k => k !== 'token')) ndFail('notes_diary_command_not_allowed');
  const { token } = params;
  if (typeof token !== 'string' || !NOTES_DIARY_TOKEN_RE.test(token) || /^[-@]/.test(token)) ndFail('notes_diary_command_not_allowed');
  return {
    args: ['docs', '+fetch', '--as', 'user', '--doc', token, '--doc-format', 'markdown'],
    content: undefined,
  };
}

async function ndFileExists(file) {
  try { await ndFs.promises.access(file); return true; } catch { return false; }
}

export async function resolveNotesDiaryCli(config = {}, env = process.env) {
  if (typeof config?.cli === 'string' && /\.(mjs|cjs|js)$/iu.test(config.cli)) ndFail('notes_diary_cli_invalid');
  const envOverride = env?.NOTES_DIARY_CLI;
  const requested = envOverride || config?.cli || 'lark-cli';
  if (typeof requested !== 'string' || !requested.trim() || /[\r\n\0]/u.test(requested)) ndFail('notes_diary_cli_invalid');
  if (/\.(mjs|cjs|js)$/iu.test(requested)) {
    if (!envOverride) ndFail('notes_diary_cli_invalid');
    return { cli: process.execPath, prefix: [ndPath.resolve(requested)] };
  }
  if (process.platform !== 'win32') return { cli: requested, prefix: [] };
  if (/\.exe$/iu.test(requested)) return { cli: requested, prefix: [] };
  if (requested !== 'lark-cli' && ndPath.basename(requested).toLowerCase() !== 'lark-cli.cmd') ndFail('notes_diary_cli_invalid');
  const roots = requested === 'lark-cli'
    ? String(env?.PATH || '').split(ndPath.delimiter)
    : [ndPath.dirname(ndPath.resolve(requested))];
  for (const root of roots.filter(Boolean)) {
    for (const candidate of [
      ndPath.join(root, 'lark-cli.exe'),
      ndPath.join(root, 'node_modules', '@larksuite', 'cli', 'bin', 'lark-cli.exe'),
    ]) {
      if (await ndFileExists(candidate)) return { cli: candidate, prefix: [] };
    }
  }
  ndFail('notes_diary_cli_not_found');
}

export async function runNotesDiaryCli({ operation, args, content, config }) {
  if (!NOTES_DIARY_CLI_OPS.includes(operation) || !Array.isArray(args)) ndFail('notes_diary_command_not_allowed');
  const scratch = await ndFs.promises.mkdtemp(ndPath.join(ndOs.tmpdir(), 'notes-diary-'));
  try {
    if (content !== undefined) {
      await ndFs.promises.writeFile(ndPath.join(scratch, 'content.md'), content, { encoding: 'utf8', mode: 0o600 });
    }
    const { cli, prefix } = await resolveNotesDiaryCli(config);
    const envelope = await new Promise((resolve, reject) => {
      const child = ndCp.spawn(cli, [...prefix, ...args], {
        shell: false,
        cwd: scratch,
        windowsHide: true,
        env: {
          ...process.env,
          LARK_CLI_NO_PROXY: '1',
          LARKSUITE_CLI_NO_UPDATE_NOTIFIER: '1',
          LARKSUITE_CLI_NO_SKILLS_NOTIFIER: '1',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '', size = 0, overflow = false;
      child.stdout.setEncoding('utf8');
      // Drain stderr without retaining or echoing upstream messages.
      child.stderr.resume();
      child.stdout.on('data', chunk => {
        size += Buffer.byteLength(chunk);
        if (size > NOTES_DIARY_LIMITS.cliStdoutBytes) { overflow = true; child.kill(); }
        else stdout += chunk;
      });
      const timer = setTimeout(() => child.kill(), NOTES_DIARY_LIMITS.cliTimeoutMs);
      child.once('error', () => { clearTimeout(timer); reject(new NotesDiaryInputError('notes_diary_cli_spawn_failed')); });
      child.once('close', code => {
        clearTimeout(timer);
        if (overflow || code !== 0) return reject(new NotesDiaryInputError('notes_diary_cli_failed'));
        let parsed;
        try { parsed = JSON.parse(stdout); } catch { return reject(new NotesDiaryInputError('notes_diary_cli_invalid_json')); }
        if (!ndObject(parsed) || parsed.ok !== true || parsed.identity !== 'user') {
          return reject(new NotesDiaryInputError('notes_diary_cli_invalid_response'));
        }
        resolve(parsed);
      });
    });
    return ndObject(envelope.data) ? envelope.data : {};
  } finally {
    await ndFs.promises.rm(scratch, { recursive: true, force: true });
  }
}

// ---------- Ledger (<stateDir>/notes_diary_ledger.json) ----------
const NOTES_DIARY_LEDGER_FORMAT = 'notes-diary-ledger-v1';

function ndReadLedger(stateDir) {
  const text = ndReadSafeText(stateDir, ['notes_diary_ledger.json'], NOTES_DIARY_LIMITS.ledgerBytes);
  if (text === null) return { format: NOTES_DIARY_LEDGER_FORMAT, entries: [] };
  let parsed;
  try { parsed = JSON.parse(text); } catch { ndFail('notes_diary_ledger_invalid'); }
  if (!ndObject(parsed) || parsed.format !== NOTES_DIARY_LEDGER_FORMAT || !Array.isArray(parsed.entries)) {
    ndFail('notes_diary_ledger_invalid');
  }
  const entries = [];
  for (const item of parsed.entries) {
    if (!ndObject(item) || typeof item.entry_id !== 'string' || !NOTES_DIARY_ENTRY_ID_RE.test(item.entry_id)
      || !ndValidDate(item.date) || (item.event_date !== undefined && !ndValidDate(item.event_date))
      || (item.retrospective !== undefined && typeof item.retrospective !== 'boolean')
      || typeof item.token !== 'string' || !NOTES_DIARY_TOKEN_RE.test(item.token)
      || typeof item.time !== 'string' || typeof item.undone !== 'boolean' || !Array.isArray(item.block_ids)
      || item.block_ids.some(id => typeof id !== 'string' || !NOTES_DIARY_BLOCK_ID_RE.test(id))) {
      ndFail('notes_diary_ledger_invalid');
    }
    const eventDate = item.event_date ?? item.date;
    entries.push({
      entry_id: item.entry_id,
      date: item.date,
      event_date: eventDate,
      retrospective: Boolean(eventDate && eventDate !== item.date),
      time: item.time,
      token: item.token,
      title: typeof item.title === 'string' ? item.title : item.date,
      heading: typeof item.heading === 'string' ? item.heading : null,
      preview: typeof item.preview === 'string' ? item.preview : '',
      fragment: typeof item.fragment === 'string' ? item.fragment : '',
      mirror_suffix: typeof item.mirror_suffix === 'string' ? item.mirror_suffix : '',
      chars_added: Number.isSafeInteger(item.chars_added) ? item.chars_added : 0,
      created_doc: Boolean(item.created_doc),
      block_ids: [...item.block_ids],
      created_at: typeof item.created_at === 'string' ? item.created_at : '',
      undone: item.undone,
      undone_at: typeof item.undone_at === 'string' ? item.undone_at : null,
    });
  }
  return { format: NOTES_DIARY_LEDGER_FORMAT, entries };
}

function ndWriteLedger(stateDir, entries) {
  const trimmed = entries.slice(-NOTES_DIARY_LIMITS.ledgerEntries);
  const body = JSON.stringify({ format: NOTES_DIARY_LEDGER_FORMAT, entries: trimmed }, null, 2) + '\n';
  ndWriteSafeAtomic(stateDir, ['notes_diary_ledger.json'], body);
}

// ---------- Local notes_mirror (notes-v1) inspection and immediate sync ----------
function ndFolderSlug(name, existingFolders) {
  const found = existingFolders.find(item => item.name === name);
  if (found) return found.dir;
  const used = new Set(existingFolders.map(item => item.dir.toLowerCase()));
  const base = name.replace(/[\\/:*?"<>|]/gu, '-').replace(/^\.+/u, '_').slice(0, 80);
  let slug = base, n = 2;
  while (used.has(slug.toLowerCase())) slug = `${base}-${n++}`;
  return slug;
}

function ndReadMirrorIndex(notesDir) {
  const text = ndReadSafeText(notesDir, ['index.json'], NOTES_DIARY_LIMITS.indexBytes, { allowMissingRoot: true });
  if (text === null) return null;
  let raw;
  try { raw = JSON.parse(text); } catch { ndFail('notes_diary_index_invalid'); }
  if (!ndObject(raw) || raw.format !== 'notes-v1' || !ndObject(raw.docs) || !Array.isArray(raw.folders)) {
    ndFail('notes_diary_index_invalid');
  }
  const folders = raw.folders
    .filter(f => ndObject(f) && typeof f.name === 'string' && typeof f.dir === 'string' && !/[/\\\0]/.test(f.dir))
    .map(f => ({ name: f.name, dir: f.dir }));
  const byDir = new Map(folders.map(f => [f.dir, f.name]));
  const docs = [];
  const byToken = new Map();
  for (const [token, d] of Object.entries(raw.docs)) {
    if (!NOTES_DIARY_TOKEN_RE.test(token) || !ndObject(d) || typeof d.file !== 'string' || !NOTES_DIARY_FILE_RE.test(d.file)
      || !byDir.has(d.top) || d.file !== `${d.top}/${token}.md` || typeof d.title !== 'string'
      || typeof d.modified !== 'string' || !Number.isFinite(Date.parse(d.modified))) {
      continue;
    }
    const doc = {
      token,
      title: d.title,
      topDir: d.top,
      topName: byDir.get(d.top),
      folder: typeof d.folder === 'string' ? d.folder : byDir.get(d.top),
      modified: d.modified,
      url: typeof d.url === 'string' ? d.url : null,
      file: d.file,
    };
    docs.push(doc);
    byToken.set(token, doc);
  }
  docs.sort((a, b) => Date.parse(b.modified) - Date.parse(a.modified) || a.token.localeCompare(b.token));
  return { raw, folders, docs, byToken };
}

function ndTitleMatchesPrimaryDate(title, targetDate) {
  if (typeof title !== 'string' || !title) return false;
  const [year, month, day] = targetDate.split('-');
  const mNum = String(Number(month)), dNum = String(Number(day));
  const mPat = month === mNum ? month : `(?:${month}|${mNum})`;
  const dPat = day === dNum ? day : `(?:${day}|${dNum})`;
  const cnRe = new RegExp('(?:^|\\D)' + year + '\\s*年\\s*' + mPat + '\\s*月\\s*' + dPat + '\\s*日');
  if (cnRe.test(title)) return true;
  const exactIsoRe = new RegExp('(?:^|\\D)' + year + '-' + month + '-' + day + '(?:\\D|' + NOTES_DIARY_END + ')');
  return exactIsoRe.test(title);
}

function ndTitleMatchesDate(title, targetDate) {
  if (ndTitleMatchesPrimaryDate(title, targetDate)) return true;
  if (typeof title !== 'string' || !title) return false;
  const [year, month, day] = targetDate.split('-');
  const mNum = String(Number(month)), dNum = String(Number(day));
  const mPat = month === mNum ? month : `(?:${month}|${mNum})`;
  const dPat = day === dNum ? day : `(?:${day}|${dNum})`;
  const fallbackRe = new RegExp('(?:^|\\D)' + year + '[-./]' + mPat + '[-./]' + dPat + '(?:\\D|' + NOTES_DIARY_END + ')');
  return fallbackRe.test(title);
}

function ndMatchDiaryDoc(mirror, diaryFolder, targetDate) {
  if (!mirror) return null;
  const candidates = mirror.docs.filter(doc => doc.topName === diaryFolder);
  if (!candidates.length) return null;
  return candidates.find(doc => ndTitleMatchesPrimaryDate(doc.title, targetDate))
    ?? candidates.find(doc => ndTitleMatchesDate(doc.title, targetDate))
    ?? null;
}

function ndSplitMirroredMarkdown(rawText) {
  const normalized = rawText.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) return { frontMatterLines: null, body: normalized };
  const end = normalized.indexOf('\n---\n', 4);
  if (end < 0) return { frontMatterLines: null, body: normalized };
  return {
    frontMatterLines: normalized.slice(4, end).split('\n'),
    body: normalized.slice(end + 5).replace(/^\n/, ''),
  };
}

function ndRenderMirroredMarkdown({ frontMatterLines, token, title, folder, url, modifiedIso, body }) {
  let lines;
  if (Array.isArray(frontMatterLines) && frontMatterLines.length > 0) {
    let replaced = false;
    lines = frontMatterLines.map(line => {
      if (/^modified:\s*/.test(line)) { replaced = true; return `modified: ${modifiedIso}`; }
      return line;
    });
    if (!replaced) lines.push(`modified: ${modifiedIso}`);
  } else {
    lines = [
      `title: ${JSON.stringify(title)}`,
      `folder: ${JSON.stringify(folder)}`,
      ...(url ? [`url: ${JSON.stringify(url)}`] : []),
      `modified: ${modifiedIso}`,
      `token: ${token}`,
    ];
  }
  const normalizedBody = body.length === 0 ? '' : (body.endsWith('\n') ? body : `${body}\n`);
  return ['---', ...lines, '---', '', normalizedBody].join('\n');
}

function ndSyncMirrorAppend({ notesDir, diaryFolder, token, title, fragment, nowMs }) {
  const mirror = ndReadMirrorIndex(notesDir);
  if (!mirror) return { synced: false, mirrorSuffix: fragment };
  const nowIso = new Date(nowMs).toISOString();
  const modifiedSec = String(Math.floor(nowMs / 1000));
  const existingMeta = mirror.byToken.get(token);
  const topDir = existingMeta ? existingMeta.topDir : ndFolderSlug(diaryFolder, mirror.folders);
  const folders = mirror.folders.some(f => f.dir === topDir)
    ? mirror.folders
    : [...mirror.folders, { name: diaryFolder, dir: topDir }];
  const fileRel = `${topDir}/${token}.md`;
  const existingRaw = ndReadSafeText(notesDir, [topDir, `${token}.md`], NOTES_DIARY_LIMITS.fileBytes);
  let frontMatterLines = null, oldBody = '';
  if (existingRaw !== null) {
    const split = ndSplitMirroredMarkdown(existingRaw);
    frontMatterLines = split.frontMatterLines;
    oldBody = split.body;
  }
  const docTitle = existingMeta?.title ?? title;
  const docFolder = existingMeta?.folder ?? diaryFolder;
  const docUrl = existingMeta?.url ?? null;
  const sep = !oldBody ? '' : oldBody.endsWith('\n\n') ? '' : oldBody.endsWith('\n') ? '\n' : '\n\n';
  const mirrorSuffix = existingRaw === null ? fragment : sep + fragment;
  const newBody = existingRaw === null ? fragment : oldBody + mirrorSuffix;
  const rendered = ndRenderMirroredMarkdown({
    frontMatterLines,
    token,
    title: docTitle,
    folder: docFolder,
    url: docUrl,
    modifiedIso: nowIso,
    body: newBody,
  });
  ndWriteSafeAtomic(notesDir, [topDir, `${token}.md`], rendered);
  const prevRawDoc = ndObject(mirror.raw.docs[token]) ? mirror.raw.docs[token] : {};
  const nextDocs = {
    ...mirror.raw.docs,
    [token]: {
      ...prevRawDoc,
      title: docTitle,
      folder: docFolder,
      top: topDir,
      url: docUrl,
      modified_time: modifiedSec,
      modified: nowIso,
      file: fileRel,
      chars: newBody.length,
      synced_at: typeof prevRawDoc.synced_at === 'string' ? prevRawDoc.synced_at : nowIso,
    },
  };
  const nextIndex = { ...mirror.raw, format: 'notes-v1', folders, docs: nextDocs };
  ndWriteSafeAtomic(notesDir, ['index.json'], JSON.stringify(nextIndex, null, 2) + '\n');
  return { synced: true, mirrorSuffix };
}

function ndStripSuffixOrFragment(body, mirrorSuffix, fragment) {
  if (typeof mirrorSuffix === 'string' && mirrorSuffix.length > 0 && body.endsWith(mirrorSuffix)) {
    return body.slice(0, body.length - mirrorSuffix.length);
  }
  if (typeof fragment === 'string' && fragment.length > 0) {
    if (body.endsWith(fragment)) {
      const rest = body.slice(0, body.length - fragment.length);
      return rest.endsWith('\n\n') ? rest.slice(0, -1) : rest;
    }
    const first = body.indexOf(fragment);
    if (first >= 0 && body.indexOf(fragment, first + 1) < 0) {
      const before = body.slice(0, first), after = body.slice(first + fragment.length);
      if (before.endsWith('\n\n') && after.startsWith('\n')) return before.slice(0, -1) + after;
      return before + after;
    }
  }
  return body;
}

function ndSyncMirrorUndo({ notesDir, entry, fetchedContent, nowMs }) {
  const mirror = ndReadMirrorIndex(notesDir);
  if (!mirror) return false;
  const meta = mirror.byToken.get(entry.token);
  if (!meta) return false;
  const existingRaw = ndReadSafeText(notesDir, [meta.topDir, `${entry.token}.md`], NOTES_DIARY_LIMITS.fileBytes);
  if (existingRaw === null && typeof fetchedContent !== 'string') return false;
  const nowIso = new Date(nowMs).toISOString();
  const modifiedSec = String(Math.floor(nowMs / 1000));
  const split = existingRaw !== null ? ndSplitMirroredMarkdown(existingRaw) : { frontMatterLines: null, body: '' };
  let nextBody;
  if (typeof fetchedContent === 'string') {
    const normalized = fetchedContent.replace(/\r\n/g, '\n');
    nextBody = normalized.length === 0 ? '' : (normalized.endsWith('\n') ? normalized : `${normalized}\n`);
  } else {
    nextBody = ndStripSuffixOrFragment(split.body, entry.mirror_suffix, entry.fragment);
  }
  const rendered = ndRenderMirroredMarkdown({
    frontMatterLines: split.frontMatterLines,
    token: entry.token,
    title: meta.title,
    folder: meta.folder,
    url: meta.url,
    modifiedIso: nowIso,
    body: nextBody,
  });
  ndWriteSafeAtomic(notesDir, [meta.topDir, `${entry.token}.md`], rendered);
  const prevRawDoc = ndObject(mirror.raw.docs[entry.token]) ? mirror.raw.docs[entry.token] : {};
  const nextDocs = {
    ...mirror.raw.docs,
    [entry.token]: {
      ...prevRawDoc,
      modified_time: modifiedSec,
      modified: nowIso,
      chars: nextBody.length,
    },
  };
  const nextIndex = { ...mirror.raw, docs: nextDocs };
  ndWriteSafeAtomic(notesDir, ['index.json'], JSON.stringify(nextIndex, null, 2) + '\n');
  return true;
}

const NOTES_DIARY_VOID_TAGS = new Set(['br', 'hr', 'img', 'col', 'source', 'cite', 'time', 'button', 'bookmark']);

function ndExtractTopLevelXmlBlockIds(xml, docToken) {
  if (typeof xml !== 'string' || !xml) return [];
  const ids = [];
  let depth = 0;
  const tagRe = /<\/?([A-Za-z][A-Za-z0-9_-]*)\b([^>]*)>/g;
  for (const match of xml.matchAll(tagRe)) {
    const full = match[0], tag = match[1].toLowerCase(), attrs = match[2] ?? '';
    if (full.startsWith('</')) {
      if (depth > 0) depth--;
      continue;
    }
    const selfClosing = full.endsWith('/>') || NOTES_DIARY_VOID_TAGS.has(tag);
    if (depth === 0 && tag !== 'title' && tag !== 'fragment') {
      const idMatch = attrs.match(/\b(?:block-)?id="([A-Za-z0-9_-]{1,128})"/);
      const id = idMatch ? idMatch[1] : null;
      if (id && id !== docToken && !/^[-@]/.test(id) && !ids.includes(id)) ids.push(id);
    }
    if (!selfClosing) depth++;
  }
  return ids;
}

function ndExtractBlockIds(data) {
  const raw = data?.document?.new_blocks;
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const ids = [];
  for (const item of raw) {
    const id = typeof item === 'string' ? item : (ndObject(item) ? item.block_id : null);
    if (typeof id !== 'string' || !NOTES_DIARY_BLOCK_ID_RE.test(id) || /^[-@]/.test(id)) return [];
    ids.push(id);
  }
  return ids;
}

// ---------- Factory ----------
function ndNormalizeRuntimeConfig(config) {
  if (!ndObject(config)) throw new Error('notes_diary_config_invalid');
  return ndParseConfigObject({
    format: config.format ?? 'notes-diary-v1',
    notes_dir: config.notes_dir,
    diary_folder: config.diary_folder,
    ...(config.parent_token !== undefined && config.parent_token !== null ? { parent_token: config.parent_token } : {}),
    ...(config.cli !== undefined && config.cli !== null ? { cli: config.cli } : {}),
  });
}

export function createNotesDiaryTools({ config, stateDir, now = () => Date.now(), runCli } = {}) {
  const normalizedConfig = ndNormalizeRuntimeConfig(config);
  if (typeof stateDir !== 'string' || !ndPath.isAbsolute(stateDir) || /[\0\r\n]/.test(stateDir)) {
    throw new Error('notes_diary_config_invalid');
  }
  if (typeof now !== 'function') throw new Error('notes_diary_config_invalid');
  if (runCli !== undefined && typeof runCli !== 'function') throw new Error('notes_diary_config_invalid');
  const cliRunner = runCli ?? runNotesDiaryCli;

  async function invokeCli(operation, params) {
    const built = buildNotesDiaryCliArgs(operation, params);
    const result = await cliRunner({
      operation,
      args: built.args,
      params: { ...params },
      content: built.content,
      config: normalizedConfig,
    });
    if (ndObject(result) && result.ok === true && ndObject(result.data)) return result.data;
    return ndObject(result) ? result : {};
  }

  function resolveLedgerDoc(ledger, mirror, targetDate) {
    for (let i = ledger.entries.length - 1; i >= 0; i--) {
      const item = ledger.entries[i];
      if (item.date !== targetDate || !NOTES_DIARY_TOKEN_RE.test(item.token)) continue;
      if (mirror) {
        const doc = mirror.byToken.get(item.token);
        if (!doc) continue;
        if (ndResolveExistingFile(normalizedConfig.notes_dir, [doc.topDir, `${doc.token}.md`]) === null) continue;
        return { token: doc.token, title: doc.title };
      }
      return { token: item.token, title: item.title || targetDate };
    }
    return null;
  }

  async function handleAppend(args, targetDate, nowMs) {
    if (args.entry_id !== undefined) ndFail('invalid_request');
    let eventDate = targetDate;
    if (args.event_date !== undefined) {
      if (!ndValidDate(args.event_date)) ndFail('notes_diary_invalid_event_date');
      if (args.event_date > targetDate) ndFail('notes_diary_future_event_date');
      eventDate = args.event_date;
    }
    const retrospective = Boolean(eventDate && eventDate !== targetDate);

    if (typeof args.text !== 'string' || args.text.includes('\0') || [...args.text].length > NOTES_DIARY_LIMITS.textChars) {
      ndFail('notes_diary_invalid_text');
    }
    const cleanText = args.text.replace(/\r\n/g, '\n').trim();
    if (!cleanText) ndFail('notes_diary_invalid_text');

    let cleanHeading = null;
    if (args.heading !== undefined) {
      if (typeof args.heading !== 'string' || /[\r\n\0]/.test(args.heading)) ndFail('notes_diary_invalid_heading');
      const trimmedHeading = args.heading.trim();
      if (!trimmedHeading || [...trimmedHeading].length > NOTES_DIARY_LIMITS.headingChars) ndFail('notes_diary_invalid_heading');
      cleanHeading = trimmedHeading;
    }

    const ledger = ndReadLedger(stateDir);
    const mirror = ndReadMirrorIndex(normalizedConfig.notes_dir);
    const timeStr = ndLocalClock(nowMs);
    const retroPrefix = retrospective ? `[补记 ${eventDate}]` : null;
    const headingTail = [retroPrefix, cleanHeading].filter(Boolean).join(' ');
    const headingLine = headingTail ? `### ${timeStr} ${headingTail}` : `### ${timeStr}`;
    const fragment = `${headingLine}\n\n${cleanText}\n`;

    let target = resolveLedgerDoc(ledger, mirror, targetDate);
    if (!target) {
      const matched = ndMatchDiaryDoc(mirror, normalizedConfig.diary_folder, targetDate);
      if (matched) {
        // Pre-verify local mirror file safety (no symlinks) before calling remote CLI.
        ndResolveExistingFile(normalizedConfig.notes_dir, [matched.topDir, `${matched.token}.md`]);
        target = { token: matched.token, title: matched.title };
      }
    }

    async function fetchTopBlockIdsBestEffort(docToken) {
      try {
        const fetched = await invokeCli('doc_fetch_ids', { token: docToken });
        const xml = typeof fetched?.markdown === 'string' ? fetched.markdown : fetched?.document?.content;
        return typeof xml === 'string' ? ndExtractTopLevelXmlBlockIds(xml, docToken) : null;
      } catch {
        return null;
      }
    }

    if (!target && normalizedConfig.parent_token) {
      try {
        const listed = await invokeCli('folder_list', { folderToken: normalizedConfig.parent_token });
        if (Array.isArray(listed?.files)) {
          const remoteHit = listed.files.find(f => ndObject(f)
            && f.type === 'docx'
            && typeof f.token === 'string'
            && NOTES_DIARY_TOKEN_RE.test(f.token)
            && typeof f.name === 'string'
            && ndTitleMatchesDate(f.name, targetDate));
          if (remoteHit) {
            target = { token: remoteHit.token, title: remoteHit.name };
          }
        }
      } catch {
        // Proceed to doc_create if folder listing is unsupported or offline.
      }
    }

    let token, title, createdDoc = false, cliData, beforeBlockIds = null;
    if (target) {
      token = target.token;
      title = target.title;
      beforeBlockIds = await fetchTopBlockIdsBestEffort(token);
      cliData = await invokeCli('doc_append', { token, content: fragment });
    } else {
      if (!normalizedConfig.parent_token) ndFail('notes_diary_doc_not_found');
      title = notesDiaryTitleForDate(targetDate);
      const createData = await invokeCli('doc_create', {
        title,
        parentToken: normalizedConfig.parent_token,
      });
      const createdId = createData?.document?.document_id;
      if (typeof createdId !== 'string' || !NOTES_DIARY_TOKEN_RE.test(createdId)) {
        ndFail('notes_diary_cli_invalid_response');
      }
      token = createdId;
      createdDoc = true;
      beforeBlockIds = await fetchTopBlockIdsBestEffort(token);
      cliData = await invokeCli('doc_append', { token, content: fragment });
      if (ndExtractBlockIds(cliData).length === 0 && ndExtractBlockIds(createData).length > 0) {
        cliData = createData;
      }
    }

    let blockIds = ndExtractBlockIds(cliData);
    if (blockIds.length === 0 && Array.isArray(beforeBlockIds)) {
      const afterBlockIds = await fetchTopBlockIdsBestEffort(token);
      if (Array.isArray(afterBlockIds)) {
        const beforeSet = new Set(beforeBlockIds);
        blockIds = afterBlockIds.filter(id => !beforeSet.has(id));
      }
    }
    const { mirrorSuffix } = ndSyncMirrorAppend({
      notesDir: normalizedConfig.notes_dir,
      diaryFolder: normalizedConfig.diary_folder,
      token,
      title,
      fragment,
      nowMs,
    });

    const entryId = `nd_${ndCrypto.randomBytes(8).toString('hex')}`;
    const charsAdded = [...fragment].length;
    const preview = ndClip(cleanText, NOTES_DIARY_LIMITS.previewChars);
    ledger.entries.push({
      entry_id: entryId,
      date: targetDate,
      event_date: eventDate,
      retrospective,
      time: timeStr,
      token,
      title,
      heading: cleanHeading,
      preview,
      fragment,
      mirror_suffix: mirrorSuffix,
      chars_added: charsAdded,
      created_doc: createdDoc,
      block_ids: blockIds,
      created_at: new Date(nowMs).toISOString(),
      undone: false,
      undone_at: null,
    });
    ndWriteLedger(stateDir, ledger.entries);

    return {
      action: 'append',
      entry_id: entryId,
      date: targetDate,
      event_date: eventDate,
      retrospective,
      token,
      title,
      created_doc: createdDoc,
      time: timeStr,
      chars_added: charsAdded,
      undoable: blockIds.length > 0,
    };
  }

  async function handleUndoLast(args, targetDate, nowMs) {
    if (args.text !== undefined || args.heading !== undefined || args.event_date !== undefined) ndFail('invalid_request');
    if (args.entry_id !== undefined && (typeof args.entry_id !== 'string' || !NOTES_DIARY_ENTRY_ID_RE.test(args.entry_id))) {
      ndFail('notes_diary_invalid_entry_id');
    }

    const ledger = ndReadLedger(stateDir);
    let entry = null;
    if (args.entry_id !== undefined) {
      const candidate = ledger.entries.find(item => item.entry_id === args.entry_id && (args.date === undefined || item.date === targetDate));
      if (!candidate) ndFail('notes_diary_entry_not_found');
      if (candidate.undone) ndFail('notes_diary_entry_already_undone');
      entry = candidate;
    } else {
      for (let i = ledger.entries.length - 1; i >= 0; i--) {
        if (ledger.entries[i].date === targetDate && !ledger.entries[i].undone) {
          entry = ledger.entries[i];
          break;
        }
      }
      if (!entry) ndFail('notes_diary_entry_not_found');
    }

    // Never fall back to overwrite: require valid, non-empty, non-overlapping block IDs owned by this entry.
    const blockIds = entry.block_ids;
    if (!Array.isArray(blockIds) || blockIds.length === 0) ndFail('notes_diary_undo_blocks_unavailable');
    if (blockIds.some(id => typeof id !== 'string' || !NOTES_DIARY_BLOCK_ID_RE.test(id))
      || new Set(blockIds).size !== blockIds.length) {
      ndFail('notes_diary_undo_blocks_unavailable');
    }
    const ownedSet = new Set(blockIds);
    const hasOverlap = ledger.entries.some(other => other.entry_id !== entry.entry_id
      && other.token === entry.token
      && !other.undone
      && Array.isArray(other.block_ids)
      && other.block_ids.some(id => ownedSet.has(id)));
    if (hasOverlap) ndFail('notes_diary_undo_blocks_unavailable');

    await invokeCli('doc_block_delete', {
      token: entry.token,
      firstId: blockIds[0],
      lastId: blockIds[blockIds.length - 1],
    });

    const mirror = ndReadMirrorIndex(normalizedConfig.notes_dir);
    if (mirror && mirror.byToken.has(entry.token)) {
      let fetchedContent = null;
      try {
        const fetched = await invokeCli('doc_fetch_md', { token: entry.token });
        const md = typeof fetched?.markdown === 'string' ? fetched.markdown : fetched?.document?.content;
        if (typeof md === 'string') fetchedContent = md;
      } catch {
        fetchedContent = null;
      }
      ndSyncMirrorUndo({
        notesDir: normalizedConfig.notes_dir,
        entry,
        fetchedContent,
        nowMs,
      });
    }

    entry.undone = true;
    entry.undone_at = new Date(nowMs).toISOString();
    ndWriteLedger(stateDir, ledger.entries);

    return {
      action: 'undo_last',
      undone: true,
      entry_id: entry.entry_id,
      date: entry.date,
      token: entry.token,
      removed_blocks: blockIds.length,
      preview: entry.preview,
    };
  }

  function handleListToday(args, targetDate) {
    if (args.text !== undefined || args.heading !== undefined || args.entry_id !== undefined || args.event_date !== undefined) ndFail('invalid_request');
    const ledger = ndReadLedger(stateDir);
    const entries = ledger.entries
      .filter(item => item.date === targetDate)
      .map(item => {
        const eventDate = item.event_date ?? item.date;
        return {
          entry_id: item.entry_id,
          event_date: eventDate,
          retrospective: Boolean(eventDate && eventDate !== item.date),
          time: item.time,
          heading: item.heading ?? null,
          preview: item.preview,
          token: item.token,
          undone: Boolean(item.undone),
          undoable: !item.undone && Array.isArray(item.block_ids) && item.block_ids.length > 0,
        };
      });
    return {
      action: 'list_today',
      date: targetDate,
      count: entries.length,
      active_count: entries.filter(item => !item.undone).length,
      entries,
    };
  }

  const allowedKeys = ['action', 'text', 'heading', 'date', 'event_date', 'entry_id'];
  function normalizeInputArgs(rawArgs) {
    if (!ndObject(rawArgs) || Object.keys(rawArgs).some(key => !allowedKeys.includes(key))) {
      ndFail('invalid_request');
    }
    const rawAction = rawArgs.action === undefined || rawArgs.action === null || rawArgs.action === ''
      ? 'append'
      : rawArgs.action;
    const out = { action: rawAction };
    for (const key of ['heading', 'date', 'event_date', 'entry_id']) {
      if (rawArgs[key] !== undefined && rawArgs[key] !== null && rawArgs[key] !== '') {
        out[key] = rawArgs[key];
      }
    }
    if (rawArgs.text !== undefined) {
      if (rawAction !== 'append' && (rawArgs.text === null || rawArgs.text === '')) {
        // Ignore empty/null placeholder text sent by strict schema tool-callers on undo_last / list_today.
      } else {
        out.text = rawArgs.text;
      }
    }
    return out;
  }

  let serialQueue = Promise.resolve();
  const serialize = task => {
    const run = serialQueue.then(task, task);
    serialQueue = run.catch(() => {});
    return run;
  };

  const handlers = {
    async notes_append(rawArgs = {}) {
      const args = normalizeInputArgs(rawArgs);
      const action = args.action;
      if (!NOTES_DIARY_ACTIONS.includes(action)) ndFail('notes_diary_invalid_action');
      if (args.date !== undefined && !ndValidDate(args.date)) ndFail('notes_diary_invalid_date');
      return serialize(async () => {
        const nowMs = now();
        const targetDate = args.date ?? notesDiaryDayOf(nowMs);
        if (action === 'append') return handleAppend(args, targetDate, nowMs);
        if (action === 'undo_last') return handleUndoLast(args, targetDate, nowMs);
        return handleListToday(args, targetDate);
      });
    },
  };

  return { tools: NOTES_DIARY_TOOLS, handlers };
}
