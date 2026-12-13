import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  NOTES_DIARY_TOOL_NAMES,
  NOTES_DIARY_TOOLS,
  NotesDiaryInputError,
  buildNotesDiaryCliArgs,
  createNotesDiaryTools,
  loadNotesDiaryConfig,
  notesDiaryDayOf,
  notesDiaryTitleForDate,
  resolveNotesDiaryCli,
  runNotesDiaryCli,
} from './notes_diary_tools.mjs';
import { notesReadDoc, notesRecent } from './notes_tools.mjs';

const BASE_NOW = Date.parse('2026-12-12T14:35:00+08:00');

function makeTempDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeMirrorFixture(t, docs = DEFAULT_DOCS, folders = [{ name: '日记/日报', dir: '日记-日报' }, { name: '工作', dir: '工作' }]) {
  const notesDir = makeTempDir(t, 'notes-diary-mirror-');
  const index = {
    format: 'notes-v1',
    folders,
    last_run: { at: '2026-12-12T06:00:00.000Z' },
    docs: {},
  };
  for (const d of docs) {
    const file = `${d.top}/${d.token}.md`;
    mkdirSync(join(notesDir, d.top), { recursive: true });
    const fm = [
      '---',
      `title: ${JSON.stringify(d.title)}`,
      `folder: ${JSON.stringify(d.folder)}`,
      ...(d.url ? [`url: ${JSON.stringify(d.url)}`] : []),
      `modified: ${d.modified}`,
      `token: ${d.token}`,
      '---',
      '',
      d.body,
    ].join('\n') + '\n';
    writeFileSync(join(notesDir, file), fm, 'utf8');
    index.docs[d.token] = {
      title: d.title,
      folder: d.folder,
      top: d.top,
      url: d.url ?? null,
      modified_time: String(Math.floor(Date.parse(d.modified) / 1000)),
      modified: d.modified,
      file,
      chars: (d.body + '\n').length,
      synced_at: '2026-12-12T06:00:00.000Z',
    };
  }
  writeFileSync(join(notesDir, 'index.json'), JSON.stringify(index, null, 2) + '\n', 'utf8');
  return notesDir;
}

const DEFAULT_DOCS = [
  {
    token: 'doc20261212',
    title: '2026-12-12 日记',
    folder: '日记/日报/十二月',
    top: '日记-日报',
    url: 'https://example.feishu.cn/docx/doc20261212',
    modified: '2026-12-12T01:00:00.000Z',
    body: '早上喝了热美式，出门办事。',
  },
  {
    token: 'doc20261211',
    title: '2026.12.11 随笔',
    folder: '日记/日报/十二月',
    top: '日记-日报',
    url: null,
    modified: '2026-12-11T12:00:00.000Z',
    body: '昨天傍晚散步了一圈。',
  },
  {
    token: 'docWork1',
    title: '2026-12-12 工作纪要',
    folder: '工作',
    top: '工作',
    url: null,
    modified: '2026-12-12T03:00:00.000Z',
    body: '工作文件夹里的同日期文档不应被当作日记。',
  },
];

async function expectInputError(promise, expectedCode) {
  await assert.rejects(promise, err => err instanceof NotesDiaryInputError && err.message === expectedCode);
}

test('candidate inline hard constraints: node-only imports, no replacement patterns, no forbidden tokens, safe prefixes', () => {
  const source = readFileSync(new URL('./notes_diary_tools.mjs', import.meta.url), 'utf8');
  const imports = [...source.matchAll(/(?:from\s*|import\s*\()(['"])([^'"]+)\1/g)].map(m => m[2]);
  assert.ok(imports.length > 0);
  for (const spec of imports) {
    assert.ok(spec.startsWith('node:'), `non-builtin import forbidden: ${spec}`);
  }
  assert.equal(/\$[$&`'<0-9]/.test(source), false, 'source must never contain String.replace replacement patterns');
  assert.equal(
    /domain_tools|personal_data_domains|coreRemember|domain-config/.test(source),
    false,
    'source must never contain W3 forbidden identifiers',
  );

  // Check every top-level declaration uses nd*, NOTES_DIARY_*, NotesDiary*, or *NotesDiary* / notesDiary*.
  for (const line of source.replace(/\r\n/g, '\n').split('\n')) {
    const importMatch = line.match(/^import\s+\*\s+as\s+([A-Za-z0-9_$]+)/);
    if (importMatch) {
      assert.match(importMatch[1], /^nd[A-Z]/, `import namespace must use nd prefix: ${importMatch[1]}`);
    }
    const declMatch = line.match(/^(?:export\s+)?(?:async\s+)?(?:const|let|var|function|class)\s+([A-Za-z0-9_$]+)/);
    if (declMatch) {
      const name = declMatch[1];
      assert.match(
        name,
        /^(?:nd[A-Z]|NOTES_DIARY_|NotesDiary|notesDiary|(?:load|create|build|resolve|run)NotesDiary)/,
        `top-level symbol may collide when inlined: ${name}`,
      );
    }
  }

  assert.deepEqual(NOTES_DIARY_TOOL_NAMES, ['notes_append']);
  assert.equal(NOTES_DIARY_TOOLS.length, 1);
  assert.equal(NOTES_DIARY_TOOLS[0].requiredScope, 'i.write');
  assert.deepEqual(NOTES_DIARY_TOOLS[0].annotations, {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  });
});

test('loadNotesDiaryConfig: absent returns null, UTF-8 BOM supported, malformed or invalid fails closed', t => {
  const stateDir = makeTempDir(t, 'notes-diary-cfg-');
  const notesDir = makeTempDir(t, 'notes-diary-dir-');

  assert.equal(loadNotesDiaryConfig(stateDir), null);

  // UTF-8 BOM + minimal valid config
  writeFileSync(
    join(stateDir, 'notes_diary.json'),
    '\uFEFF' + JSON.stringify({ format: 'notes-diary-v1', notes_dir: notesDir, diary_folder: '日记/日报' }),
    'utf8',
  );
  assert.deepEqual(loadNotesDiaryConfig(stateDir), {
    format: 'notes-diary-v1',
    notes_dir: notesDir,
    diary_folder: '日记/日报',
    parent_token: null,
    cli: 'lark-cli',
  });

  // Full valid config
  writeFileSync(
    join(stateDir, 'notes_diary.json'),
    JSON.stringify({
      format: 'notes-diary-v1',
      notes_dir: notesDir,
      diary_folder: '日记/日报',
      parent_token: 'fldcn_DiaryFolder_2026',
      cli: 'C:\\tools\\lark-cli.exe',
    }),
    'utf8',
  );
  assert.deepEqual(loadNotesDiaryConfig(stateDir), {
    format: 'notes-diary-v1',
    notes_dir: notesDir,
    diary_folder: '日记/日报',
    parent_token: 'fldcn_DiaryFolder_2026',
    cli: 'C:\\tools\\lark-cli.exe',
  });

  // Invalid configurations must throw notes_diary_config_invalid
  const badConfigs = [
    '{ broken json',
    JSON.stringify({ format: 'notes-diary-v2', notes_dir: notesDir, diary_folder: '日记' }),
    JSON.stringify({ format: 'notes-diary-v1', notes_dir: 'relative/path', diary_folder: '日记' }),
    JSON.stringify({ format: 'notes-diary-v1', notes_dir: notesDir + '\0bad', diary_folder: '日记' }),
    JSON.stringify({ format: 'notes-diary-v1', notes_dir: notesDir, diary_folder: '   ' }),
    JSON.stringify({ format: 'notes-diary-v1', notes_dir: notesDir, diary_folder: '日'.repeat(101) }),
    JSON.stringify({ format: 'notes-diary-v1', notes_dir: notesDir, diary_folder: '日记', parent_token: '../escape' }),
    JSON.stringify({ format: 'notes-diary-v1', notes_dir: notesDir, diary_folder: '日记', parent_token: '' }),
    JSON.stringify({ format: 'notes-diary-v1', notes_dir: notesDir, diary_folder: '日记', cli: 'evil.mjs' }),
    JSON.stringify({ format: 'notes-diary-v1', notes_dir: notesDir, diary_folder: '日记', cli: 'bad\ncli' }),
    JSON.stringify({ format: 'notes-diary-v1', notes_dir: notesDir, diary_folder: '日记', unknown_extra: true }),
  ];
  for (const raw of badConfigs) {
    writeFileSync(join(stateDir, 'notes_diary.json'), raw, 'utf8');
    assert.throws(() => loadNotesDiaryConfig(stateDir), /^Error: notes_diary_config_invalid$/);
  }
});

test('04:00 Asia/Shanghai diary day boundary attributes pre-04:00 late night to previous day', async t => {
  assert.equal(notesDiaryDayOf(Date.parse('2026-12-12T02:30:00+08:00')), '2026-12-11');
  assert.equal(notesDiaryDayOf(Date.parse('2026-12-12T03:59:59+08:00')), '2026-12-11');
  assert.equal(notesDiaryDayOf(Date.parse('2026-12-12T04:00:00+08:00')), '2026-12-12');

  const notesDir = makeMirrorFixture(t);
  const stateDir = makeTempDir(t, 'notes-diary-state-');
  const calls = [];
  const lateNow = Date.parse('2026-12-12T02:30:00+08:00');
  const { handlers } = createNotesDiaryTools({
    config: { format: 'notes-diary-v1', notes_dir: notesDir, diary_folder: '日记/日报' },
    stateDir,
    now: () => lateNow,
    runCli: async call => {
      calls.push(call);
      return { document: { document_id: 'doc20261211', new_blocks: [{ block_id: 'blk_late_1' }, { block_id: 'blk_late_2' }] } };
    },
  });

  // At 02:30+08:00 on 12-12, targetDate is 2026-12-11, which matches doc20261211 ("2026.12.11 随笔")
  const res = await handlers.notes_append({ text: '凌晨两点半看完一部老电影，记在昨晚日记里。', heading: '深夜观影' });
  assert.equal(res.date, '2026-12-11');
  assert.equal(res.token, 'doc20261211');
  assert.equal(res.time, '02:30');
  assert.equal(res.created_doc, false);
  const appendCalls = calls.filter(c => c.operation === 'doc_append');
  assert.equal(appendCalls.length, 1);
  assert.equal(appendCalls[0].content, '### 02:30 深夜观影\n\n凌晨两点半看完一部老电影，记在昨晚日记里。\n');

  const doc = notesReadDoc(notesDir, { token: 'doc20261211' });
  assert.match(doc.content, /昨天傍晚散步了一圈。\n\n### 02:30 深夜观影\n\n凌晨两点半看完一部老电影/);
});

test('append to existing diary updates Feishu via closed args and immediately syncs local mirror for notes_read/notes_recent', async t => {
  const notesDir = makeMirrorFixture(t);
  const stateDir = makeTempDir(t, 'notes-diary-state-');
  const calls = [];
  const { handlers } = createNotesDiaryTools({
    config: { format: 'notes-diary-v1', notes_dir: notesDir, diary_folder: '日记/日报' },
    stateDir,
    now: () => BASE_NOW,
    runCli: async call => {
      calls.push(call);
      return {
        ok: true,
        identity: 'user',
        data: {
          document: {
            document_id: 'doc20261212',
            new_blocks: [{ block_id: 'doxcnB1' }, { block_id: 'doxcnB2' }],
          },
        },
      };
    },
  });

  const appended = await handlers.notes_append({
    text: '  走在梧桐树下突然想到下周的分享会提纲。  ',
    heading: '路上随想',
  });

  assert.equal(appended.action, 'append');
  assert.match(appended.entry_id, /^nd_[0-9a-f]{16}$/);
  assert.equal(appended.date, '2026-12-12');
  assert.equal(appended.token, 'doc20261212');
  assert.equal(appended.title, '2026-12-12 日记');
  assert.equal(appended.created_doc, false);
  assert.equal(appended.time, '14:35');
  assert.equal(appended.undoable, true);
  assert.ok(appended.chars_added > 0);

  const appendCalls = calls.filter(c => c.operation === 'doc_append');
  assert.equal(appendCalls.length, 1);
  assert.deepEqual(appendCalls[0].args, [
    'docs', '+update', '--as', 'user', '--doc', 'doc20261212',
    '--doc-format', 'markdown', '--command', 'append', '--content', '@content.md',
  ]);
  assert.equal(appendCalls[0].content, '### 14:35 路上随想\n\n走在梧桐树下突然想到下周的分享会提纲。\n');

  // Verify YAML front matter preserved (including url & folder) and modified updated
  const rawMd = readFileSync(join(notesDir, '日记-日报', 'doc20261212.md'), 'utf8');
  assert.match(rawMd, /url: "https:\/\/example\.feishu\.cn\/docx\/doc20261212"/);
  assert.match(rawMd, /folder: "日记\/日报\/十二月"/);
  assert.match(rawMd, new RegExp(`modified: ${new Date(BASE_NOW).toISOString().replace('.', '\\.')}`));

  // Verify notes_tools.mjs immediately sees the updated content and chars count!
  const readBack = notesReadDoc(notesDir, { token: 'doc20261212' });
  assert.equal(
    readBack.content,
    '早上喝了热美式，出门办事。\n\n### 14:35 路上随想\n\n走在梧桐树下突然想到下周的分享会提纲。\n',
  );
  assert.equal(readBack.chars, readBack.content.length);

  const recent = notesRecent(notesDir, { date: '2026-12-12', folder: '日记/日报' }, BASE_NOW);
  assert.equal(recent.docs.length, 1);
  assert.equal(recent.docs[0].token, 'doc20261212');
});

test('missing diary doc: creates automatically when parent_token configured, or fails with notes_diary_doc_not_found without parent_token', async t => {
  const notesDir = makeMirrorFixture(t, [DEFAULT_DOCS[1]]); // Only 2026.12.11 exists
  const stateNoParent = makeTempDir(t, 'notes-diary-noparent-');

  const noParent = createNotesDiaryTools({
    config: { format: 'notes-diary-v1', notes_dir: notesDir, diary_folder: '日记/日报' },
    stateDir: stateNoParent,
    now: () => BASE_NOW,
    runCli: async () => { throw new Error('should not invoke CLI'); },
  });
  await expectInputError(noParent.handlers.notes_append({ text: '今天还没有日记' }), 'notes_diary_doc_not_found');

  // Now with parent_token configured: checks folder_list, auto-creates Chinese title doc, appends content, and syncs mirror + index.json
  const stateWithParent = makeTempDir(t, 'notes-diary-withparent-');
  const calls = [];
  let clock = BASE_NOW;
  const withParent = createNotesDiaryTools({
    config: {
      format: 'notes-diary-v1',
      notes_dir: notesDir,
      diary_folder: '日记/日报',
      parent_token: 'fldDiaryDec2026',
    },
    stateDir: stateWithParent,
    now: () => clock,
    runCli: async call => {
      calls.push(call);
      if (call.operation === 'folder_list') {
        return { files: [] };
      }
      if (call.operation === 'doc_create') {
        return {
          document: {
            document_id: 'docCreated1212',
          },
        };
      }
      if (call.operation === 'doc_fetch_ids') {
        const appendCount = calls.filter(c => c.operation === 'doc_append').length;
        if (appendCount === 0) {
          return {
            doc_id: 'docCreated1212',
            markdown: '<title id="docCreated1212">2026 年 12 月 12 日</title>\n',
          };
        }
        if (appendCount === 1) {
          return {
            doc_id: 'docCreated1212',
            markdown: '<title id="docCreated1212">2026 年 12 月 12 日</title>\n<h3 id="blkCreate1">14:35</h3>\n<p id="blkCreate2">新建今天第一段日记。</p>\n',
          };
        }
        return {
          doc_id: 'docCreated1212',
          markdown: '<title id="docCreated1212">2026 年 12 月 12 日</title>\n<h3 id="blkCreate1">14:35</h3>\n<p id="blkCreate2">新建今天第一段日记。</p>\n<h3 id="blkAppend3">15:00</h3>\n<ul id="blkAppend4"><li id="blkChildLi">下午三点补充第二段。</li></ul>\n',
        };
      }
      return {
        document: {
          document_id: 'docCreated1212',
          new_blocks: [],
        },
      };
    },
  });

  assert.equal(notesDiaryTitleForDate('2026-12-09'), '2026 年 12 月 9 日');
  const first = await withParent.handlers.notes_append({ text: '新建今天第一段日记。' });
  assert.equal(first.created_doc, true);
  assert.equal(first.token, 'docCreated1212');
  assert.equal(first.title, '2026 年 12 月 12 日');
  assert.equal(first.undoable, true);
  const createCall = calls.find(c => c.operation === 'doc_create');
  assert.deepEqual(createCall.args, [
    'docs', '+create', '--as', 'user', '--title', '2026 年 12 月 12 日', '--parent-token', 'fldDiaryDec2026',
  ]);
  const firstAppendCall = calls.find(c => c.operation === 'doc_append');
  assert.equal(firstAppendCall.content, '### 14:35\n\n新建今天第一段日记。\n');

  // Immediately readable via notesReadDoc
  const createdRead = notesReadDoc(notesDir, { token: 'docCreated1212' });
  assert.equal(createdRead.title, '2026 年 12 月 12 日');
  assert.equal(createdRead.top, '日记/日报');
  assert.equal(createdRead.content, '### 14:35\n\n新建今天第一段日记。\n');

  // Second append on the same day reuses docCreated1212 via doc_append and records only top-level XML block IDs (ignoring nested <li id="blkChildLi">)
  clock += 25 * 60 * 1000; // 15:00
  const second = await withParent.handlers.notes_append({ text: '下午三点补充第二段。' });
  assert.equal(second.created_doc, false);
  assert.equal(second.token, 'docCreated1212');
  assert.equal(second.undoable, true);
  const savedLedger = JSON.parse(readFileSync(join(stateWithParent, 'notes_diary_ledger.json'), 'utf8'));
  assert.deepEqual(savedLedger.entries[0].block_ids, ['blkCreate1', 'blkCreate2']);
  assert.deepEqual(savedLedger.entries[1].block_ids, ['blkAppend3', 'blkAppend4']);
  assert.equal(
    notesReadDoc(notesDir, { token: 'docCreated1212' }).content,
    '### 14:35\n\n新建今天第一段日记。\n\n### 15:00\n\n下午三点补充第二段。\n',
  );
});

test('undo_last: generates exact single-block and multi-block block_delete args, rolls back mirror, rejects repeat undo, never overwrites', async t => {
  const notesDir = makeMirrorFixture(t);
  const stateDir = makeTempDir(t, 'notes-diary-undo-');
  const calls = [];
  let clock = BASE_NOW;
  let fetchResponse = {};

  const { handlers } = createNotesDiaryTools({
    config: { format: 'notes-diary-v1', notes_dir: notesDir, diary_folder: '日记/日报' },
    stateDir,
    now: () => clock,
    runCli: async call => {
      calls.push(call);
      if (call.operation === 'doc_append') {
        if (calls.filter(c => c.operation === 'doc_append').length === 1) {
          return { document: { new_blocks: [{ block_id: 'blk_single_1' }] } };
        }
        return { document: { new_blocks: [{ block_id: 'blk_multi_1' }, { block_id: 'blk_multi_2' }, { block_id: 'blk_multi_3' }] } };
      }
      if (call.operation === 'doc_block_delete') return { deleted: true };
      if (call.operation === 'doc_fetch_md') return fetchResponse;
      throw new Error(`unexpected op: ${call.operation}`);
    },
  });

  const first = await handlers.notes_append({ text: '第一条单块记录。' });
  clock += 10 * 60 * 1000;
  const second = await handlers.notes_append({ text: '第二条多块记录。\n\n带第二段落。', heading: '多块' });

  // Undo latest (second -> multi-block range delete, local strip fallback when doc_fetch_md returns {})
  clock += 60 * 1000;
  const undoSecond = await handlers.notes_append({ action: 'undo_last' });
  assert.deepEqual(undoSecond, {
    action: 'undo_last',
    undone: true,
    entry_id: second.entry_id,
    date: '2026-12-12',
    token: 'doc20261212',
    removed_blocks: 3,
    preview: '第二条多块记录。 带第二段落。',
  });

  const multiDeleteCall = calls.find(c => c.operation === 'doc_block_delete');
  assert.deepEqual(multiDeleteCall.args, [
    'docs', '+update', '--as', 'user', '--doc', 'doc20261212',
    '--command', 'block_delete', '--start-block-id', 'blk_multi_1', '--end-block-id', 'blk_multi_3',
  ]);
  assert.equal(calls.some(c => c.args.includes('overwrite')), false);

  // Mirror stripped back to only first append!
  assert.equal(
    notesReadDoc(notesDir, { token: 'doc20261212' }).content,
    '早上喝了热美式，出门办事。\n\n### 14:35\n\n第一条单块记录。\n',
  );

  // Repeat undo with explicit entry_id fails
  await expectInputError(
    handlers.notes_append({ action: 'undo_last', entry_id: second.entry_id }),
    'notes_diary_entry_already_undone',
  );

  // Undo first entry (single-block --block-id, with doc_fetch_md returning authoritative body)
  fetchResponse = { document: { document_id: 'doc20261212', content: '早上喝了热美式，出门办事。\n' } };
  const undoFirst = await handlers.notes_append({ action: 'undo_last', entry_id: first.entry_id });
  assert.equal(undoFirst.removed_blocks, 1);
  const deleteCalls = calls.filter(c => c.operation === 'doc_block_delete');
  assert.deepEqual(deleteCalls[1].args, [
    'docs', '+update', '--as', 'user', '--doc', 'doc20261212',
    '--command', 'block_delete', '--block-id', 'blk_single_1',
  ]);
  assert.equal(notesReadDoc(notesDir, { token: 'doc20261212' }).content, '早上喝了热美式，出门办事。\n');

  // Undo again when all entries are undone fails with notes_diary_entry_not_found
  await expectInputError(handlers.notes_append({ action: 'undo_last' }), 'notes_diary_entry_not_found');
});

test('undo_last refuses safely with notes_diary_undo_blocks_unavailable when block_ids are missing (even on newly created doc)', async t => {
  const notesDir = makeMirrorFixture(t, []);
  const stateDir = makeTempDir(t, 'notes-diary-noblocks-');
  const calls = [];
  const { handlers } = createNotesDiaryTools({
    config: {
      format: 'notes-diary-v1',
      notes_dir: notesDir,
      diary_folder: '日记/日报',
      parent_token: 'fldParent1',
    },
    stateDir,
    now: () => BASE_NOW,
    runCli: async call => {
      calls.push(call);
      // doc_create returns document_id without new_blocks
      return { document: { document_id: 'docNoBlocks1' } };
    },
  });

  const created = await handlers.notes_append({ text: '新建文档但没有返回块列表。' });
  assert.equal(created.created_doc, true);
  assert.equal(created.undoable, false);

  const countBeforeUndo = calls.length;
  await expectInputError(handlers.notes_append({ action: 'undo_last' }), 'notes_diary_undo_blocks_unavailable');
  // Must NOT invoke overwrite or any CLI command when blocks are unavailable!
  assert.equal(calls.length, countBeforeUndo);
});

test('list_today and strict input validation', async t => {
  const notesDir = makeMirrorFixture(t);
  const stateDir = makeTempDir(t, 'notes-diary-list-');
  let n = 0;
  const { handlers } = createNotesDiaryTools({
    config: { format: 'notes-diary-v1', notes_dir: notesDir, diary_folder: '日记/日报' },
    stateDir,
    now: () => BASE_NOW + n * 60000,
    runCli: async call => {
      if (call.operation === 'doc_append') {
        n++;
        return n === 1
          ? { document: { new_blocks: [{ block_id: 'b_list_1' }] } }
          : { document: {} };
      }
      return {};
    },
  });

  assert.deepEqual(await handlers.notes_append({ action: 'list_today' }), {
    action: 'list_today',
    date: '2026-12-12',
    count: 0,
    active_count: 0,
    entries: [],
  });

  const e1 = await handlers.notes_append({ text: '上午买了一束洋甘菊。', heading: '买花' });
  const e2 = await handlers.notes_append({ text: '中午吃了一碗葱油拌面。' });
  await handlers.notes_append({ action: 'undo_last', entry_id: e1.entry_id });

  const listed = await handlers.notes_append({ action: 'list_today' });
  assert.equal(listed.date, '2026-12-12');
  assert.equal(listed.count, 2);
  assert.equal(listed.active_count, 1);
  assert.deepEqual(listed.entries, [
    {
      entry_id: e1.entry_id,
      event_date: '2026-12-12',
      retrospective: false,
      time: '14:35',
      heading: '买花',
      preview: '上午买了一束洋甘菊。',
      token: 'doc20261212',
      undone: true,
      undoable: false,
    },
    {
      entry_id: e2.entry_id,
      event_date: '2026-12-12',
      retrospective: false,
      time: '14:36',
      heading: null,
      preview: '中午吃了一碗葱油拌面。',
      token: 'doc20261212',
      undone: false,
      undoable: false,
    },
  ]);

  // Input validation rejections
  await expectInputError(handlers.notes_append(null), 'invalid_request');
  await expectInputError(handlers.notes_append({ text: 'ok', extra_field: 1 }), 'invalid_request');
  await expectInputError(handlers.notes_append({ action: 'overwrite', text: 'no' }), 'notes_diary_invalid_action');
  await expectInputError(handlers.notes_append({ text: '   ' }), 'notes_diary_invalid_text');
  await expectInputError(handlers.notes_append({ text: '字'.repeat(4001) }), 'notes_diary_invalid_text');
  await expectInputError(handlers.notes_append({ text: 'ok', heading: '多行\n标题' }), 'notes_diary_invalid_heading');
  await expectInputError(handlers.notes_append({ text: 'ok', heading: '   ' }), 'notes_diary_invalid_heading');
  await expectInputError(handlers.notes_append({ text: 'ok', heading: '标'.repeat(81) }), 'notes_diary_invalid_heading');
  await expectInputError(handlers.notes_append({ text: 'ok', date: '2026-02-30' }), 'notes_diary_invalid_date');
  await expectInputError(handlers.notes_append({ text: 'ok', entry_id: e1.entry_id }), 'invalid_request');
  await expectInputError(handlers.notes_append({ action: 'undo_last', text: 'bad' }), 'invalid_request');
  await expectInputError(handlers.notes_append({ action: 'undo_last', entry_id: '../evil' }), 'notes_diary_invalid_entry_id');
  await expectInputError(handlers.notes_append({ action: 'undo_last', entry_id: 'nd_nonexistent' }), 'notes_diary_entry_not_found');
  await expectInputError(handlers.notes_append({ action: 'list_today', text: 'bad' }), 'invalid_request');
});

test('closed CLI builder, Windows lark-cli.exe resolution, and real subprocess scratch cleanup + stderr redaction', async t => {
  // Closed command builder rejects unknown operations and flag injection
  assert.throws(() => buildNotesDiaryCliArgs('doc_overwrite', { token: 'abc' }), e => e.message === 'notes_diary_command_not_allowed');
  assert.throws(() => buildNotesDiaryCliArgs('doc_append', { token: '--bad', content: 'hi' }), e => e.message === 'notes_diary_command_not_allowed');
  assert.throws(() => buildNotesDiaryCliArgs('doc_create', { title: '--flag', content: 'hi' }), e => e.message === 'notes_diary_command_not_allowed');

  // Windows lark-cli.exe lookup inside node_modules/@larksuite/cli/bin/lark-cli.exe
  const fakeBinRoot = makeTempDir(t, 'notes-diary-bin-');
  const nestedExe = join(fakeBinRoot, 'node_modules', '@larksuite', 'cli', 'bin', 'lark-cli.exe');
  mkdirSync(join(fakeBinRoot, 'node_modules', '@larksuite', 'cli', 'bin'), { recursive: true });
  writeFileSync(nestedExe, '');
  if (process.platform === 'win32') {
    const resolved = await resolveNotesDiaryCli({ cli: 'lark-cli' }, { PATH: fakeBinRoot });
    assert.equal(resolved.cli, nestedExe);
    assert.deepEqual(resolved.prefix, []);
    await expectInputError(resolveNotesDiaryCli({ cli: 'lark-cli' }, { PATH: makeTempDir(t, 'empty-path-') }), 'notes_diary_cli_not_found');
  }

  // Real subprocess test via NOTES_DIARY_CLI test script override: verifies @content.md in isolated scratch cwd, cleanup, and no stderr leak
  const scriptDir = makeTempDir(t, 'notes-diary-fakecli-');
  const fakeCliScript = join(scriptDir, 'fake_lark_cli.mjs');
  const cwdMarkerFile = join(scriptDir, 'observed_cwd.txt');
  writeFileSync(
    fakeCliScript,
    [
      "import { readFileSync, writeFileSync } from 'node:fs';",
      "import { join } from 'node:path';",
      `writeFileSync(${JSON.stringify(cwdMarkerFile)}, process.cwd(), 'utf8');`,
      "if (process.argv.includes('docFailToken')) {",
      "  process.stderr.write('SENSITIVE_UPSTREAM_SECRET_TOKEN_12345\\n');",
      "  process.exit(1);",
      "}",
      "const idx = process.argv.indexOf('--content');",
      "const arg = idx >= 0 ? process.argv[idx + 1] : '';",
      "if (arg !== '@content.md') process.exit(2);",
      "const body = readFileSync(join(process.cwd(), 'content.md'), 'utf8');",
      "process.stdout.write(JSON.stringify({ ok: true, identity: 'user', data: { echoed: body, document: { new_blocks: [{ block_id: 'b_sub_1' }] } } }));",
    ].join('\n'),
    'utf8',
  );

  const prevEnv = process.env.NOTES_DIARY_CLI;
  process.env.NOTES_DIARY_CLI = fakeCliScript;
  t.after(() => {
    if (prevEnv === undefined) delete process.env.NOTES_DIARY_CLI;
    else process.env.NOTES_DIARY_CLI = prevEnv;
  });

  const okBuilt = buildNotesDiaryCliArgs('doc_append', { token: 'docSub1', content: '### 10:00\n\n子进程测试\n' });
  const okData = await runNotesDiaryCli({ ...okBuilt, operation: 'doc_append', config: { cli: 'lark-cli' } });
  assert.equal(okData.echoed, '### 10:00\n\n子进程测试\n');
  const observedCwd = readFileSync(cwdMarkerFile, 'utf8');
  assert.equal(existsSync(observedCwd), false, 'scratch cwd directory must be deleted in finally');

  const failBuilt = buildNotesDiaryCliArgs('doc_append', { token: 'docFailToken', content: '### 10:00\n\n失败测试\n' });
  await assert.rejects(
    runNotesDiaryCli({ ...failBuilt, operation: 'doc_append', config: { cli: 'lark-cli' } }),
    err => {
      assert.ok(err instanceof NotesDiaryInputError);
      assert.equal(err.message, 'notes_diary_cli_failed');
      assert.equal(String(err.stack ?? '').includes('SENSITIVE_UPSTREAM_SECRET_TOKEN_12345'), false);
      return true;
    },
  );
  const observedFailCwd = readFileSync(cwdMarkerFile, 'utf8');
  assert.equal(existsSync(observedFailCwd), false, 'scratch cwd directory must be deleted even on failure');
});

test('symlinked mirror files are rejected', { skip: process.platform === 'win32' }, async t => {
  const notesDir = makeMirrorFixture(t);
  const stateDir = makeTempDir(t, 'notes-diary-sym-state-');
  const outside = makeTempDir(t, 'notes-diary-outside-');
  writeFileSync(join(outside, 'target.md'), 'outside');
  rmSync(join(notesDir, '日记-日报', 'doc20261212.md'));
  symlinkSync(join(outside, 'target.md'), join(notesDir, '日记-日报', 'doc20261212.md'));

  let cliCalled = false;
  const { handlers } = createNotesDiaryTools({
    config: { format: 'notes-diary-v1', notes_dir: notesDir, diary_folder: '日记/日报' },
    stateDir,
    now: () => BASE_NOW,
    runCli: async () => { cliCalled = true; return { document: { new_blocks: [{ block_id: 'b1' }] } }; },
  });
  await expectInputError(handlers.notes_append({ text: '拒绝符号链接写入' }), 'notes_diary_path_forbidden');
  assert.equal(cliCalled, false, 'CLI must not be invoked when mirror target is a symlink');
  assert.deepEqual(readdirSync(outside), ['target.md']);
  assert.equal(readFileSync(join(outside, 'target.md'), 'utf8'), 'outside');
});

test('title matching prefers exact YYYY-MM-DD over YYYY/MM/DD, supports YYYY/MM/DD fallback, and caps ledger at 200 entries', async t => {
  const notesDir = makeMirrorFixture(t, [
    {
      token: 'docSlash1210',
      title: '日记 2026/12/10',
      folder: '日记/日报',
      top: '日记-日报',
      modified: '2026-12-10T10:00:00.000Z',
      body: '斜杠日期格式。',
    },
    {
      token: 'docSlash1212',
      title: '2026/12/12 备忘',
      folder: '日记/日报',
      top: '日记-日报',
      modified: '2026-12-12T05:00:00.000Z',
      body: '更新更晚但非连字符格式。',
    },
    {
      token: 'docExact1212',
      title: '2026-12-12 正篇',
      folder: '日记/日报',
      top: '日记-日报',
      modified: '2026-12-12T01:00:00.000Z',
      body: '精确 YYYY-MM-DD 格式。',
    },
  ]);
  const stateDir = makeTempDir(t, 'notes-diary-cap-');
  const { handlers } = createNotesDiaryTools({
    config: { format: 'notes-diary-v1', notes_dir: notesDir, diary_folder: '日记/日报' },
    stateDir,
    now: () => BASE_NOW,
    runCli: async ({ params }) => ({ document: { document_id: params.token, new_blocks: [{ block_id: 'blk_ok' }] } }),
  });

  // Exact YYYY-MM-DD wins over newer YYYY/MM/DD
  const exactRes = await handlers.notes_append({ text: '命中精确日期标题。' });
  assert.equal(exactRes.token, 'docExact1212');

  // YYYY/MM/DD fallback works when exact YYYY-MM-DD does not exist
  const slashRes = await handlers.notes_append({ date: '2026-12-10', text: '命中斜杠日期标题。' });
  assert.equal(slashRes.token, 'docSlash1210');

  // Seed ledger to 198 entries, append 5 more, and verify ledger deserializes cleanly and retains only the latest 200
  const currentLedger = JSON.parse(readFileSync(join(stateDir, 'notes_diary_ledger.json'), 'utf8'));
  const filler = Array.from({ length: 196 }, (_, i) => ({
    entry_id: `nd_seed_${String(i).padStart(6, '0')}`,
    date: '2026-12-01',
    time: '09:00',
    token: 'docExact1212',
    title: '2026-12-01',
    heading: null,
    preview: `历史条目 ${i}`,
    fragment: `### 09:00\n\n历史条目 ${i}\n`,
    mirror_suffix: `\n### 09:00\n\n历史条目 ${i}\n`,
    chars_added: 18,
    created_doc: false,
    block_ids: [`blk_seed_${i}`],
    created_at: '2026-12-01T01:00:00.000Z',
    undone: false,
    undone_at: null,
  }));
  writeFileSync(
    join(stateDir, 'notes_diary_ledger.json'),
    JSON.stringify({ format: 'notes-diary-ledger-v1', entries: [...filler, ...currentLedger.entries] }, null, 2) + '\n',
    'utf8',
  );
  for (let i = 0; i < 5; i++) {
    await handlers.notes_append({ text: `批量条目 ${i}` });
  }
  const savedLedger = JSON.parse(readFileSync(join(stateDir, 'notes_diary_ledger.json'), 'utf8'));
  assert.equal(savedLedger.entries.length, 200);
  assert.equal(savedLedger.entries[0].entry_id, 'nd_seed_000003');
  assert.match(savedLedger.entries[199].preview, /批量条目 4/);
});

test('retrospective morning catch-up append with event_date tags heading [补记 YYYY-MM-DD], records ledger/list_today fields, and rejects invalid/future event_date', async t => {
  const notesDir = makeMirrorFixture(t);
  const stateDir = makeTempDir(t, 'notes-diary-retro-');
  const calls = [];
  const morningNow = Date.parse('2026-12-12T09:20:00+08:00');
  const { handlers } = createNotesDiaryTools({
    config: { format: 'notes-diary-v1', notes_dir: notesDir, diary_folder: '日记/日报' },
    stateDir,
    now: () => morningNow,
    runCli: async call => {
      calls.push(call);
      return { document: { document_id: 'doc20261212', new_blocks: [{ block_id: `blk_retro_${calls.length}` }] } };
    },
  });

  // 1. Retrospective append without heading -> ### 09:20 [补记 2026-12-11]
  const retroPlain = await handlers.notes_append({
    text: '昨晚下班后去吃了潮汕牛肉火锅，九点半回家看书。',
    event_date: '2026-12-11',
  });
  const appendCalls = () => calls.filter(c => c.operation === 'doc_append');
  assert.equal(retroPlain.date, '2026-12-12');
  assert.equal(retroPlain.event_date, '2026-12-11');
  assert.equal(retroPlain.retrospective, true);
  assert.equal(retroPlain.token, 'doc20261212');
  assert.equal(appendCalls()[0].content, '### 09:20 [补记 2026-12-11]\n\n昨晚下班后去吃了潮汕牛肉火锅，九点半回家看书。\n');

  // 2. Retrospective append with heading -> ### 09:20 [补记 2026-12-11] 昨晚游泳
  const retroWithHeading = await handlers.notes_append({
    text: '自由泳一千米，配速比上周稳。',
    heading: '昨晚游泳',
    event_date: '2026-12-11',
  });
  assert.equal(retroWithHeading.date, '2026-12-12');
  assert.equal(retroWithHeading.event_date, '2026-12-11');
  assert.equal(retroWithHeading.retrospective, true);
  assert.equal(appendCalls()[1].content, '### 09:20 [补记 2026-12-11] 昨晚游泳\n\n自由泳一千米，配速比上周稳。\n');

  // 3. Same-day event_date === targetDate is NOT retrospective and omits [补记 ...]
  const sameDay = await handlers.notes_append({
    text: '早上到工位先冲了一杯挂耳。',
    event_date: '2026-12-12',
  });
  assert.equal(sameDay.date, '2026-12-12');
  assert.equal(sameDay.event_date, '2026-12-12');
  assert.equal(sameDay.retrospective, false);
  assert.equal(appendCalls()[2].content, '### 09:20\n\n早上到工位先冲了一杯挂耳。\n');

  // Mirror of today's diary doc contains the tagged retrospective headings
  const doc = notesReadDoc(notesDir, { token: 'doc20261212' });
  assert.match(doc.content, /### 09:20 \[补记 2026-12-11\]\n\n昨晚下班后去吃了潮汕牛肉火锅/);
  assert.match(doc.content, /### 09:20 \[补记 2026-12-11\] 昨晚游泳\n\n自由泳一千米/);

  // Ledger and list_today report event_date and retrospective accurately
  const ledger = JSON.parse(readFileSync(join(stateDir, 'notes_diary_ledger.json'), 'utf8'));
  assert.equal(ledger.entries[0].event_date, '2026-12-11');
  assert.equal(ledger.entries[0].retrospective, true);
  assert.equal(ledger.entries[2].event_date, '2026-12-12');
  assert.equal(ledger.entries[2].retrospective, false);

  const listed = await handlers.notes_append({ action: 'list_today' });
  assert.equal(listed.entries.length, 3);
  assert.equal(listed.entries[0].event_date, '2026-12-11');
  assert.equal(listed.entries[0].retrospective, true);
  assert.equal(listed.entries[1].heading, '昨晚游泳');
  assert.equal(listed.entries[1].retrospective, true);
  assert.equal(listed.entries[2].event_date, '2026-12-12');
  assert.equal(listed.entries[2].retrospective, false);

  // 4. Invalid and future event_date are rejected fail-closed
  await expectInputError(handlers.notes_append({ text: '非法日期', event_date: '2026-02-29' }), 'notes_diary_invalid_event_date');
  await expectInputError(handlers.notes_append({ text: '非法格式', event_date: 'yesterday' }), 'notes_diary_invalid_event_date');
  await expectInputError(handlers.notes_append({ text: '未来发生日', event_date: '2026-12-13' }), 'notes_diary_future_event_date');
  await expectInputError(handlers.notes_append({ text: '相对目标日未来', date: '2026-12-10', event_date: '2026-12-11' }), 'notes_diary_future_event_date');
  await expectInputError(handlers.notes_append({ action: 'undo_last', event_date: '2026-12-11' }), 'invalid_request');
  await expectInputError(handlers.notes_append({ action: 'list_today', event_date: '2026-12-11' }), 'invalid_request');
});

test('Chinese diary title matching, remote folder_list dedup before mirror runs, and Sesame-style empty optional arguments', async t => {
  // 1. Local mirror doc with Chinese unpadded title ("2026 年 12 月 9 日") matches 2026-12-09
  const notesDir = makeMirrorFixture(t, [
    {
      token: 'docCn1209',
      title: '2026 年 12 月 9 日',
      folder: '日记/日报',
      top: '日记-日报',
      url: null,
      modified: '2026-12-09T09:00:00.000Z',
      body: '上午在办公室整理方案。',
    },
  ]);
  const stateDir = makeTempDir(t, 'notes-diary-cn-');
  const calls = [];
  const { handlers } = createNotesDiaryTools({
    config: {
      format: 'notes-diary-v1',
      notes_dir: notesDir,
      diary_folder: '日记/日报',
      parent_token: 'fldDiaryRoot',
    },
    stateDir,
    now: () => Date.parse('2026-12-12T10:15:00+08:00'),
    runCli: async call => {
      calls.push(call);
      if (call.operation === 'folder_list') {
        return {
          files: [
            { name: '2026 年 12 月 12 日', token: 'docRemote1212', type: 'docx' },
          ],
        };
      }
      if (call.operation === 'doc_fetch_ids') {
        const appendsFor1212 = calls.filter(c => c.operation === 'doc_append' && c.args.includes('docRemote1212')).length;
        return {
          markdown: appendsFor1212 === 0
            ? '<title id="docRemote1212">2026 年 12 月 12 日</title>\n<p id="blkExisting">早上手写的开头</p>\n'
            : '<title id="docRemote1212">2026 年 12 月 12 日</title>\n<p id="blkExisting">早上手写的开头</p>\n<h3 id="blkNew1">10:15</h3>\n<p id="blkNew2">通过语音追加的一段</p>\n',
        };
      }
      if (call.operation === 'doc_fetch_md') {
        return { document: { content: '早上手写的开头\n\n### 10:15\n\n通过语音追加的一段\n' } };
      }
      if (call.operation === 'doc_block_delete') {
        return { deleted: true };
      }
      if (call.operation === 'doc_append' && call.args.includes('docRemote1212')) {
        return { document: { document_id: 'docRemote1212' } }; // Real lark-cli 1.0.98 omits new_blocks on text appends
      }
      return { document: { new_blocks: [{ block_id: `blk_${calls.length}` }] } };
    },
  });

  // Matches existing Chinese-titled mirror doc for 2026-12-09 AND tolerates Sesame empty-string optional args
  const cnMatch = await handlers.notes_append({
    action: '',
    text: '补充一条九号记录',
    heading: '',
    date: '2026-12-09',
    event_date: '',
    entry_id: '',
  });
  assert.equal(cnMatch.created_doc, false);
  assert.equal(cnMatch.token, 'docCn1209');
  assert.equal(cnMatch.title, '2026 年 12 月 9 日');

  // Remote folder_list finds user-created Feishu doc for 2026-12-12 before 30-min mirror runs -> reuses docRemote1212 without doc_create!
  const remoteMatch = await handlers.notes_append({
    action: 'append',
    text: '通过语音追加的一段',
    heading: null,
    date: null,
    event_date: null,
    entry_id: null,
  });
  assert.equal(remoteMatch.created_doc, false);
  assert.equal(remoteMatch.token, 'docRemote1212');
  assert.equal(remoteMatch.undoable, true);
  assert.equal(calls.some(c => c.operation === 'doc_create'), false);

  // Undo with Sesame empty-string padding deletes only blkNew1..blkNew2, leaving blkExisting untouched
  const undone = await handlers.notes_append({
    action: 'undo_last',
    text: '',
    heading: '',
    date: '',
    event_date: '',
    entry_id: '',
  });
  assert.equal(undone.undone, true);
  assert.equal(undone.removed_blocks, 2);
  const delCall = calls.find(c => c.operation === 'doc_block_delete');
  assert.deepEqual(delCall.args.slice(-4), ['--start-block-id', 'blkNew1', '--end-block-id', 'blkNew2']);
});

test('cross-frontend undo description, delete_content (whole block, section, inline), delete_doc to recycle bin, and diary-folder confinement', async t => {
  assert.match(NOTES_DIARY_TOOLS[0].description, /共享同一份追加账本/);
  assert.match(NOTES_DIARY_TOOLS[0].description, /delete_content/);
  assert.match(NOTES_DIARY_TOOLS[0].description, /delete_doc/);

  const notesDir = makeMirrorFixture(t);
  const stateDir = makeTempDir(t, 'notes-diary-del-');
  const calls = [];
  let currentXml = [
    '<title id="doc20261212">2026-12-12 日记</title>',
    '<p id="blkHand1">早上喝了热美式，顺路买了一个很难吃的牛角包。</p>',
    '<h3 id="blkSecH">11:00 上午杂记</h3>',
    '<p id="blkSecP1">上午写了周报草稿。</p>',
    '<p id="blkSecP2">跟同事对了下周排期。</p>',
    '<h3 id="blkNextH">14:00 下午计划</h3>',
    '<p id="blkDup1">重复词测试段落甲</p>',
    '<p id="blkDup2">重复词测试段落乙</p>',
  ].join('\n');
  let currentMd = [
    '早上喝了热美式，顺路买了一个很难吃的牛角包。',
    '',
    '### 11:00 上午杂记',
    '',
    '上午写了周报草稿。',
    '',
    '跟同事对了下周排期。',
    '',
    '### 14:00 下午计划',
    '',
    '重复词测试段落甲',
    '',
    '重复词测试段落乙',
  ].join('\n');

  const { handlers } = createNotesDiaryTools({
    config: {
      format: 'notes-diary-v1',
      notes_dir: notesDir,
      diary_folder: '日记/日报',
      parent_token: 'fldDiaryDec',
    },
    stateDir,
    now: () => BASE_NOW,
    runCli: async call => {
      calls.push(call);
      if (call.operation === 'doc_fetch_ids') return { markdown: currentXml };
      if (call.operation === 'doc_fetch_md') return { markdown: currentMd };
      if (call.operation === 'doc_block_delete') return { deleted: true };
      if (call.operation === 'doc_str_delete') return { updated: true };
      if (call.operation === 'doc_delete') return { deleted: true };
      if (call.operation === 'folder_list') {
        // Even if remote API briefly still lists deleted doc20261212, deletedTokens set must skip it
        return { files: [{ name: '2026-12-12 日记', token: 'doc20261212', type: 'docx' }] };
      }
      if (call.operation === 'doc_create') {
        return { document: { document_id: 'docRecreated1212' } };
      }
      if (call.operation === 'doc_append') {
        return { document: { document_id: call.params.token, new_blocks: [{ block_id: 'blkRecreated1' }] } };
      }
      throw new Error(`unexpected op: ${call.operation}`);
    },
  });

  // 1. Folder confinement: attempting delete_content or delete_doc on work-folder docWork1 is forbidden
  await expectInputError(
    handlers.notes_append({ action: 'delete_content', token: 'docWork1', target_text: '工作文件夹' }),
    'notes_diary_doc_forbidden',
  );
  await expectInputError(
    handlers.notes_append({ action: 'delete_doc', token: 'docWork1' }),
    'notes_diary_doc_forbidden',
  );

  // 2. Ambiguous target_text fails closed without calling delete
  await expectInputError(
    handlers.notes_append({ action: 'delete_content', target_text: '重复词测试段落' }),
    'notes_diary_ambiguous_target',
  );
  await expectInputError(
    handlers.notes_append({ action: 'delete_content', target_text: '根本不存在的句子' }),
    'notes_diary_content_not_found',
  );

  // 3. Inline text deletion inside a handwritten paragraph (whole_block: false)
  currentMd = currentMd.replace('，顺路买了一个很难吃的牛角包', '');
  const inlineDel = await handlers.notes_append({
    action: 'delete_content',
    target_text: '，顺路买了一个很难吃的牛角包',
    whole_block: false,
    text: '',
    heading: '',
  });
  assert.equal(inlineDel.deleted, true);
  assert.equal(inlineDel.mode, 'inline_text');
  const strDelCall = calls.find(c => c.operation === 'doc_str_delete');
  assert.deepEqual(strDelCall.args, [
    'docs', '+update', '--as', 'user', '--doc', 'doc20261212',
    '--doc-format', 'markdown', '--command', 'str_replace', '--pattern', '，顺路买了一个很难吃的牛角包', '--content', '',
  ]);

  // 4. Whole section deletion (delete_section: true on ### 11:00 上午杂记 -> deletes blkSecH..blkSecP2, stops before blkNextH!)
  currentMd = '早上喝了热美式。\n\n### 14:00 下午计划\n\n重复词测试段落甲\n';
  const secDel = await handlers.notes_append({
    action: 'delete_content',
    target_text: '11:00 上午杂记',
    delete_section: true,
  });
  assert.equal(secDel.deleted, true);
  assert.equal(secDel.mode, 'blocks');
  assert.equal(secDel.removed_blocks, 3);
  const blkDelCall = calls.find(c => c.operation === 'doc_block_delete');
  assert.deepEqual(blkDelCall.args.slice(-4), ['--start-block-id', 'blkSecH', '--end-block-id', 'blkSecP2']);
  assert.match(notesReadDoc(notesDir, { token: 'doc20261212' }).content, /### 14:00 下午计划/);

  // 5. Entire diary doc deletion (delete_doc -> moves to Feishu Recycle Bin, purges mirror, allows clean re-creation)
  const docDel = await handlers.notes_append({
    action: 'delete_doc',
    text: '',
    heading: '',
    target_text: '',
  });
  assert.deepEqual(docDel, {
    action: 'delete_doc',
    deleted: true,
    moved_to_recycle_bin: true,
    date: '2026-12-12',
    token: 'doc20261212',
    title: '2026-12-12 日记',
  });
  const driveDelCall = calls.find(c => c.operation === 'doc_delete');
  assert.deepEqual(driveDelCall.args, [
    'drive', '+delete', '--as', 'user', '--file-token', 'doc20261212', '--type', 'docx', '--yes',
  ]);
  assert.equal(existsSync(join(notesDir, '日记-日报', 'doc20261212.md')), false);
  assert.equal(notesRecent(notesDir, { date: '2026-12-12', folder: '日记/日报' }, BASE_NOW).docs.length, 0);
  assert.equal((await handlers.notes_append({ action: 'list_today' })).count, 0);

  // Subsequent append on the same day creates a fresh doc instead of writing to trashed doc20261212
  const recreated = await handlers.notes_append({ text: '删掉旧篇后重新写今天第一段。' });
  assert.equal(recreated.created_doc, true);
  assert.equal(recreated.token, 'docRecreated1212');
  assert.equal(recreated.title, '2026 年 12 月 12 日');
});
