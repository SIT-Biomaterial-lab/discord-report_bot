'use strict';

const MESSAGE_LIMIT = 2000;
const FALLBACK_THREAD_NAME = 'ERROR';

// Discord の文字数制限を守る。改行・空白を優先し、サロゲートペアを分割しない。
// すべての文字を保持するので、長い研究報告も欠落しない。
function splitMessage(text, limit = MESSAGE_LIMIT) {
  if (!Number.isInteger(limit) || limit < 2) throw new RangeError('limit must be at least 2');
  const chunks = [];
  let rest = String(text);
  while (rest.length > limit) {
    let end = limit;
    if (/[\uD800-\uDBFF]/.test(rest[end - 1]) && /[\uDC00-\uDFFF]/.test(rest[end])) end--;
    const newline = rest.lastIndexOf('\n', end - 1) + 1;
    const space = rest.lastIndexOf(' ', end - 1) + 1;
    if (newline >= end / 2) end = newline;
    else if (space >= end / 2) end = space;
    chunks.push(rest.slice(0, end));
    rest = rest.slice(end);
  }
  if (rest) chunks.push(rest);
  return chunks;
}

function getTodayJST(now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now).map(({ type, value }) => [type, value]));
  return `${parts.year}/${parts.month}/${parts.day}`;
}

async function replyInteraction(interaction, text) {
  const [first, ...rest] = splitMessage(text);
  await interaction.editReply({ content: first });
  for (const content of rest) await interaction.followUp({ content });
}

async function sendTemplate(thread, template) {
  for (const content of splitMessage(template)) await thread.send({ content });
}

// 全アーカイブをページ単位で検索。名前が重複した場合は誤投稿を防ぐため曖昧扱い。
async function fetchForumThreads(forum) {
  const active = await forum.threads.fetchActive();
  const threads = new Map(active.threads);
  let before;
  for (;;) {
    const archived = await forum.threads.fetchArchived({ limit: 100, before });
    for (const [id, thread] of archived.threads) threads.set(id, thread);
    if (!archived.hasMore) break;
    const timestamps = [...archived.threads.values()].map((t) => t.archiveTimestamp)
      .filter(Number.isFinite);
    if (!timestamps.length) throw new Error('アーカイブ検索の続きが取得できません。');
    const next = Math.min(...timestamps);
    if (before !== undefined && next >= before) throw new Error('アーカイブ検索の進行が停止しました。');
    before = next;
  }
  return [...threads.values()];
}

function findUniqueThread(threads, name) {
  const matches = threads.filter((thread) => thread.name === name);
  return matches.length === 1 ? matches[0] : null;
}

module.exports = {
  FALLBACK_THREAD_NAME, splitMessage, getTodayJST, replyInteraction,
  sendTemplate, fetchForumThreads, findUniqueThread,
};
