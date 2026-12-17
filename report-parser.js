'use strict';

const SECTION_LABELS = ['報告内容', '結言'];
const STOP_LABELS = new Set(['補足', '補足資料', '参考文献', '謝辞', '付録', '議論']);
const DATE_RE = /(?<!\d)(\d{4})[／/](\d{1,2})[／/](\d{1,2})(?!\d)/;
const NUMBERED_HEADING_RE = /^(\d+(?:\.\d+)*)(?:\s*\.\s*|\s+)(\D.*)$/;

function emptyReport() {
  return { date: null, title: null, name: null, reportContent: null, conclusion: null };
}

function normalizeStructure(text) {
  // 検出用にだけ全角英数字やピリオドを半角化。本文・数式には適用しない。
  return text.normalize('NFKC').trim();
}

function normalizeDate(match) {
  const [, y, m, d] = match;
  const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  if (date.getUTCFullYear() !== Number(y) ||
      date.getUTCMonth() + 1 !== Number(m) ||
      date.getUTCDate() !== Number(d)) return null;
  return `${y}/${m.padStart(2, '0')}/${d.padStart(2, '0')}`;
}

function readHeading(line) {
  const normalized = normalizeStructure(line);
  const numbered = normalized.match(NUMBERED_HEADING_RE);
  if (numbered) return { number: numbered[1], label: numbered[2].trim() };
  if (STOP_LABELS.has(normalized) || SECTION_LABELS.includes(normalized)) {
    return { number: null, label: normalized };
  }
  return null;
}

function extractSection(lines, label, fromIndex) {
  const start = lines.findIndex((line, index) => index >= fromIndex && readHeading(line)?.label === label);
  if (start < 0) return null;
  const parent = readHeading(lines[start]);
  let end = lines.length;

  for (let i = start + 1; i < lines.length; i++) {
    const next = readHeading(lines[i]);
    if (!next) continue;
    // 2. 報告内容 の中の 2.1. 実験結果 などは本文に残す。
    if (parent.number && next.number?.startsWith(parent.number + '.') &&
        !SECTION_LABELS.includes(next.label) && !STOP_LABELS.has(next.label)) continue;
    end = i;
    break;
  }
  return lines.slice(start + 1, end).join('\n').trim() || null;
}

function extractReportFields(rawText) {
  const result = emptyReport();
  const lines = String(rawText ?? '').replace(/\r\n?/g, '\n').split('\n');
  let dateLine = -1;
  let rawDate;
  for (let i = 0; i < lines.length; i++) {
    const match = normalizeStructure(lines[i]).match(DATE_RE);
    if (match && normalizeDate(match)) {
      result.date = normalizeDate(match);
      dateLine = i;
      rawDate = match[0];
      break;
    }
  }
  if (dateLine < 0) return result;

  // 数字の全角・半角だけを日付行で合わせ、タイトルに含まれる文字は保持する。
  const dateSource = lines[dateLine].replace(/[０-９／]/g, (c) => c.normalize('NFKC'));
  const dateIndex = dateSource.indexOf(rawDate.replace(/／/g, '/'));
  const titleLine = dateIndex >= 0 ? lines[dateLine].slice(0, dateIndex) : '';
  result.title = [...lines.slice(0, dateLine), titleLine]
    .map((line) => line.trim()).filter(Boolean).join(' ') || null;

  const afterDate = dateIndex >= 0 ? lines[dateLine].slice(dateIndex + rawDate.length).trim() : '';
  let nameLine = dateLine + 1;
  while (nameLine < lines.length && !lines[nameLine].trim()) nameLine++;
  const name = afterDate || lines[nameLine]?.trim();
  if (name && !readHeading(name)) result.name = name;
  const contentStart = afterDate || !result.name ? dateLine + 1 : nameLine + 1;

  result.reportContent = extractSection(lines, '報告内容', contentStart);
  result.conclusion = extractSection(lines, '結言', contentStart);
  return result;
}

function cleanName(rawName) {
  if (!rawName) return null;
  // 学籍番号だけの行も氏名として扱わない。欧文氏名そのものは削除しない。
  const trimmed = rawName.trim();
  const id = /^(?=[A-Za-z0-9０-９Ａ-Ｚａ-ｚ]*[0-9０-９])[A-Za-z0-9０-９Ａ-Ｚａ-ｚ]+(?:\s+|$)/u;
  const stripped = trimmed.replace(id, '').replace(/\s+/gu, '');
  return stripped || null;
}

function parseFilename(filename = '') {
  let decodedName = filename;
  try { decodedName = decodeURIComponent(filename); } catch { /* 元の名前を使用 */ }
  let rest = decodedName.normalize('NFKC').replace(/\.pdf$/i, '')
    .replace(/\d{4}[-_]?\d{2}[-_]?\d{2}/g, '');
  let type = '報告会';

  // 明示された種別を優先。従来の「Gの1文字」判定は種別が失われた場合に限定。
  if (/g[ _-]*セミ|グルセミ/i.test(rest)) {
    type = 'Gセミ';
    rest = rest.replace(/g[ _-]*セミ|グルセミ/gi, '');
  } else if (/報告会/.test(rest)) {
    rest = rest.replace(/報告会/g, '');
  } else if (/(^|[\s_-])g(?=$|[\s_-])/i.test(rest)) {
    type = 'Gセミ';
    rest = rest.replace(/(^|[\s_-])g(?=$|[\s_-])/gi, '$1');
  } else if (/^[\s_-]*g(?=[^A-Za-z])/i.test(rest)) {
    type = 'Gセミ';
    rest = rest.replace(/^[\s_-]*g/i, '');
  } else if (/g/i.test(rest)) {
    // 日本語部分が消失した旧ファイル名への互換性。氏名内のGには触れない。
    type = 'Gセミ';
  }
  rest = rest.replace(/^[\s_-]+|[\s_-]+$/g, '').replace(/_+/g, ' ');
  return { type, name: cleanName(rest) };
}

function buildTemplate({ dateStr, type, name, title, reportContent, conclusion }) {
  return [
    `${dateStr} ${type} ${name}`,
    `## ${title || ''}`,
    '### 報告内容',
    reportContent || '',
    '',
    '### 結言',
    conclusion || '',
    '',
    '### 議論',
  ].join('\n');
}

module.exports = { emptyReport, extractReportFields, cleanName, parseFilename, buildTemplate };
