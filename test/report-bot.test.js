'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { repairSymbolText, isSymbolFont, hasUnresolvedCharacters } = require('../symbol-font');
const { readPdfText, downloadPdf } = require('../pdf-reader');
const { extractReportFields, cleanName, parseFilename, buildTemplate } = require('../report-parser');
const { splitMessage, getTodayJST, fetchForumThreads, findUniqueThread } = require('../discord-utils');
const { analyzeAttachment, planDelivery } = require('../report-service');
const { handleReportCommand, handleReportMessage } = require('../index');
const { ChannelType } = require('discord.js');

const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', name));
const reportPdf = fixture('japanese-report.pdf');

test('SymbolとSymbolMTのギリシャ文字26+26字形を復元し、一般英字は維持', () => {
  const latin = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  const expected = 'ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖαβχδεφγηιϕκλμνοπθρστυϖωξψζ';
  assert.equal(repairSymbolText(latin, 'ABCDEF+SymbolMT'), expected);
  assert.equal(repairSymbolText(latin, 'Helvetica'), latin);
  assert.equal(repairSymbolText('NaCl PNIPAM PS-PB ABC', 'Segoe UI Symbol'), 'NaCl PNIPAM PS-PB ABC');
  assert.equal(repairSymbolText('αβγθμΩ', 'Symbol'), 'αβγθμΩ');
  assert.equal(repairSymbolText('µΩ∆', 'Symbol'), 'μΩΔ');
  assert.equal(isSymbolFont('ABCDEF+SymbolMT'), true);
  assert.equal(isSymbolFont('Segoe UI Symbol'), false);
});

test('Symbolの私用領域を復元し、未解決文字は検出する', () => {
  assert.equal(repairSymbolText('\uF061\uF062\uF067\uF06D\uF071\uF057', 'Symbol'), 'αβγμθΩ');
  assert.equal(repairSymbolText('\uF061', 'Arial'), '\uF061');
  assert.equal(hasUnresolvedCharacters('\uF061'), true);
  assert.equal(hasUnresolvedCharacters('置換文字\uFFFD'), true);
  assert.equal(hasUnresolvedCharacters('αβγ'), false);
});

test('実PDF: 標準Symbol、誤ったASCII ToUnicode、私用領域ToUnicodeを復元する', async () => {
  const result = await readPdfText(fixture('symbol-font.pdf'));
  assert.deepEqual(result.text.split('\n'), [
    'Latin ABCabc', 'ΑΒΔΓΩαβγμθ', 'ΑΒΔΓΩαβγμθ', 'ΑΒΔΓΩαβγμθ',
  ]);
  assert.deepEqual(result.warnings, []);
});

test('実PDF: 日本語・英字・ギリシャ文字が混在する研究報告から項目を抽出', async () => {
  const parsed = await readPdfText(reportPdf);
  const report = extractReportFields(parsed.text);
  assert.equal(report.title, '高分子材料の解析');
  assert.equal(report.date, '2026/12/16');
  assert.equal(cleanName(report.name), '山田太郎');
  assert.match(report.reportContent, /2\.1\. 実験結果/);
  assert.match(report.reportContent, /ABC αβγθμΩ を測定/);
  assert.equal(report.conclusion, '良好な結果が得られた。');
  assert.deepEqual(parsed.warnings, []);
});

test('見出し番号・全角日付・CRLF・同一行の日付氏名を処理する', () => {
  const report = extractReportFields('研究α\r\n２０２６／１／２ AC123 田 中\r\n２．報告内容\r\nαβγ\r\n２．１．実験結果\r\n結果\r\n３．結言\r\n結論\r\n謝辞\r\n除外');
  assert.equal(report.date, '2026/01/02');
  assert.equal(report.title, '研究α');
  assert.equal(cleanName(report.name), '田中');
  assert.equal(report.reportContent, 'αβγ\n２．１．実験結果\n結果');
  assert.equal(report.conclusion, '結論');
  assert.equal(extractReportFields('2026/02/30\n田中').date, null);
});

test('学籍番号と氏名・ファイル名の取り扱い', () => {
  assert.equal(cleanName('AB00000　山田 太郎'), '山田太郎');
  assert.equal(cleanName('John Smith'), 'JohnSmith');
  assert.equal(cleanName('AB00000'), null);
  assert.deepEqual(parseFilename('2026-1216_Ｇセミ_田 中.PDF'), { type: 'Gセミ', name: '田中' });
  assert.deepEqual(parseFilename('2026-1216_グルセミ_田中.pdf'), { type: 'Gセミ', name: '田中' });
  assert.deepEqual(parseFilename('2026-1216_報告会_Garcia.pdf'), { type: '報告会', name: 'Garcia' });
  assert.deepEqual(parseFilename(encodeURIComponent('20261216_G_田中.pdf')), { type: 'Gセミ', name: '田中' });
  assert.deepEqual(parseFilename('20261216_報告会_AC123_田中.pdf'), { type: '報告会', name: '田中' });
});

test('テンプレートの見出しと日本時間の日付', () => {
  assert.equal(getTodayJST(new Date('2026-12-15T15:01:00Z')), '2026/12/16');
  const result = buildTemplate({ dateStr: '2026/12/16', type: 'Gセミ', name: '田中', title: 'α' });
  assert.equal(result, '2026/12/16 Gセミ 田中\n## α\n### 報告内容\n\n\n### 結言\n');
  assert.equal(buildTemplate({ dateStr: '2026/12/16', type: 'Gセミ', name: '田中', title: 'α', conclusion: '結論' }).endsWith('### 結言\n結論'), true);
});

test('2000文字上限、改行、絵文字、全データ保持', () => {
  const original = ('報告αβγ🚀\n'.repeat(450)) + 'x'.repeat(3999) + '🚀';
  const chunks = splitMessage(original);
  assert.equal(chunks.join(''), original);
  assert.ok(chunks.every((chunk) => chunk.length <= 2000));
  assert.ok(chunks.every((chunk) => !/[\uD800-\uDBFF]$/.test(chunk)));
  assert.deepEqual(splitMessage('a🚀b', 2), ['a', '🚀', 'b']);
});

test('PDFダウンロードはHTTPエラーとサイズ超過を拒否', async () => {
  await assert.rejects(downloadPdf({ url: 'https://example.test/a.pdf' },
    async () => new Response('error', { status: 404 })), /404/);
  await assert.rejects(downloadPdf({ url: 'https://example.test/a.pdf', size: 26 * 1024 * 1024 },
    () => assert.fail('fetchしない')), /25 MiB/);
  await assert.rejects(downloadPdf({ url: 'https://example.test/a.pdf' },
    async () => new Response('x', { headers: { 'content-length': String(26 * 1024 * 1024) } })), /25 MiB/);
  assert.deepEqual(await downloadPdf({ url: 'https://example.test/a.pdf' },
    async () => new Response(reportPdf)), reportPdf);
});

test('不正なPDFは拒否する', async () => {
  await assert.rejects(readPdfText(Buffer.from('これはPDFではありません')));
  await assert.rejects(readPdfText(Buffer.alloc(0)), /空ファイル/);
});

test('アーカイブ済み議事録の全ページを検索する', async () => {
  const callArgs = [];
  const a = { id: '1', name: '田中_議事録' };
  const b = { id: '2', name: '鈴木_議事録', archiveTimestamp: 200 };
  const c = { id: '3', name: 'ERROR', archiveTimestamp: 100 };
  const forum = { threads: {
    fetchActive: async () => ({ threads: new Map([[a.id, a]]) }),
    fetchArchived: async (opts) => {
      callArgs.push(opts);
      return opts.before
        ? { threads: new Map([[c.id, c]]), hasMore: false }
        : { threads: new Map([[b.id, b]]), hasMore: true };
    },
  } };
  assert.deepEqual(await fetchForumThreads(forum), [a, b, c]);
  assert.deepEqual(callArgs, [{ before: undefined, limit: 100 }, { before: 200, limit: 100 }]);
  assert.equal(findUniqueThread([a, { ...a, id: '4' }], a.name), null);
});

test('複数PDFの宛先が異なる場合はERRORへ集約する', () => {
  const a = { id: '1', name: '田中_議事録' };
  const b = { id: '2', name: '鈴木_議事録' };
  const fallback = { id: '3', name: 'ERROR' };
  const reports = [{ name: '田中' }, { name: '鈴木' }];
  assert.ok(planDelivery(reports, [a, b, fallback]).every((plan) => plan.thread === fallback));
  assert.ok(planDelivery([{ name: '田中' }, { name: '田中' }], [a, b, fallback]).every((plan) => plan.thread === a));
  assert.equal(planDelivery([{ name: '田中', reason: '認識不能' }], [a, fallback])[0].thread, fallback);
  assert.equal(planDelivery([{ name: '田中' }], [])[0].thread, null);
});

test('自動反映ではPDFの日付を使用し、ギリシャ文字を保持する', async () => {
  const result = await analyzeAttachment({ name: '20261216_Gセミ_田中.pdf' }, 'user',
    async () => readPdfText(reportPdf));
  assert.equal(result.name, '山田太郎');
  assert.equal(result.reason, null);
  assert.match(result.template, /^2026\/12\/16 Gセミ 山田太郎/);
  assert.match(result.template, /αβγθμΩ/);
});

test('スラッシュコマンドのPDF読込からDiscord投稿まで（模擬通信）', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(reportPdf));
  const sent = [];
  await handleReportCommand({
    isChatInputCommand: () => true,
    commandName: 'report',
    deferReply: async () => {},
    options: { getAttachment: () => ({ url: 'https://example.test/report.pdf' }), getString: (key) => key === 'type' ? 'Gセミ' : null },
    user: { username: 'user' },
    editReply: async ({ content }) => sent.push(content),
    followUp: async ({ content }) => sent.push(content),
  });
  assert.equal(sent.length, 1);
  assert.match(sent[0], /Gセミ 山田太郎/);
  assert.match(sent[0], /ABC αβγθμΩ/);
});

test('自動反映のPDF読込からネイティブ転送・投稿まで（模擬通信）', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(reportPdf));
  const actions = [];
  const thread = { id: '1', name: '山田太郎_議事録', archived: false, send: async ({ content }) => actions.push(['send', content]) };
  const forum = { type: ChannelType.GuildForum, threads: {
    fetchActive: async () => ({ threads: new Map([[thread.id, thread]]) }),
    fetchArchived: async () => ({ threads: new Map(), hasMore: false }),
  } };
  await handleReportMessage({
    channelId: 'report',
    author: { username: 'user', bot: false },
    client: { channels: { fetch: async () => forum } },
    attachments: new Map([['1', { name: '20261216_Gセミ_田中.pdf', url: 'https://example.test/report.pdf' }]]),
    forward: async (target) => actions.push(['forward', target.id]),
    reply: async ({ content }) => actions.push(['reply', content]),
  }, { reportChannelId: 'report', minutesForumId: 'forum' });
  assert.deepEqual(actions.map(([action]) => action), ['forward', 'send', 'reply']);
  assert.equal(actions[0][1], '1');
  assert.match(actions[1][1], /αβγθμΩ/);
});
