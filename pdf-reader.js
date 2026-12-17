'use strict';

const path = require('node:path');
const { repairSymbolText, hasUnresolvedCharacters } = require('./symbol-font');

const PDF_MAX_BYTES = 25 * 1024 * 1024;
const PDF_MAX_PAGES = 150;
const PDF_DOWNLOAD_TIMEOUT_MS = 30_000;
let pdfjsPromise;

function getPdfJs() {
  return pdfjsPromise ??= import('pdfjs-dist/legacy/build/pdf.mjs');
}

function pdfResourcePath(folder) {
  return path.join(path.dirname(require.resolve('pdfjs-dist/package.json')), folder) + path.sep;
}

// PDF.js の fontName は g_d0_f1 などの内部 ID。
// 実フォント名は operator list を読み込んだ後に取得できる。
async function resolveFontNames(page, items) {
  const ids = new Set(items.filter((item) => item.str).map((item) => item.fontName));
  if (ids.size === 0) return new Map();
  const names = new Map();

  await page.getOperatorList();
  for (const id of ids) {
    if (id && page.commonObjs.has(id)) {
      const font = page.commonObjs.get(id);
      if (font?.name) names.set(id, font.name);
    }
  }
  return names;
}

// PDF.js の改行と座標を利用し、フォント切り替えで同一行が分断されないようにする。
function renderTextItems(items, fontNames) {
  let output = '';
  let previous = null;
  for (const item of items) {
    if (typeof item.str !== 'string') continue;
    if (!item.str && !item.hasEOL) continue;
    const text = repairSymbolText(item.str, fontNames.get(item.fontName));
    const y = item.transform?.[5];
    const height = Math.abs(item.height || item.transform?.[3] || 0);
    if (previous && item.str && Number.isFinite(y) && Number.isFinite(previous.y)) {
      const tolerance = Math.max(2, Math.max(height, previous.height) * 0.5);
      if (Math.abs(y - previous.y) > tolerance && !output.endsWith('\n')) {
        output += '\n';
      }
    }
    output += text;
    if (item.hasEOL) {
      if (!output.endsWith('\n')) output += '\n';
      previous = null;
    } else if (item.str) {
      previous = { y, height };
    }
  }
  return output.trim();
}

async function readPdfText(buffer) {
  if (!buffer.length || buffer.length > PDF_MAX_BYTES) {
    throw new Error('PDFのサイズが上限（25 MiB）を超えているか、空ファイルです。');
  }

  const pdfjs = await getPdfJs();
  const task = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    cMapUrl: pdfResourcePath('cmaps'),
    cMapPacked: true,
    standardFontDataUrl: pdfResourcePath('standard_fonts'),
    wasmUrl: pdfResourcePath('wasm'),
    useSystemFonts: false,
    disableFontFace: true,
    isEvalSupported: false,
    fontExtraProperties: true,
    maxImageSize: 16_000_000,
  });

  const warnings = new Set();
  const pages = [];
  try {
    const doc = await task.promise;
    if (doc.numPages > PDF_MAX_PAGES) {
      throw new Error(`PDFのページ数が上限（${PDF_MAX_PAGES}ページ）を超えています。`);
    }

    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      try {
        const { items } = await page.getTextContent({ disableNormalization: true });
        let names = new Map();
        try {
          names = await resolveFontNames(page, items);
          if (items.some((item) => item.str && !names.has(item.fontName))) {
            warnings.add('一部のフォントを識別できなかったため、記号を原文PDFで確認してください。');
          }
        } catch {
          warnings.add('フォント情報の読み取りに失敗したページがあります。記号を原文PDFで確認してください。');
        }
        pages.push(renderTextItems(items, names));
      } finally {
        page.cleanup();
      }
    }
  } finally {
    await task.destroy();
  }

  const text = pages.join('\n');
  if (!text.trim()) warnings.add('テキストを抽出できませんでした。画像PDFには対応していません。');
  if (hasUnresolvedCharacters(text)) {
    warnings.add('Unicodeに変換できない文字が残っています。ギリシャ文字・数式などを原文PDFで確認してください。');
  }
  return { text, warnings: [...warnings] };
}

async function downloadPdf(attachment, fetchImpl = fetch) {
  if (attachment.size > PDF_MAX_BYTES) throw new Error('PDFが25 MiBを超えています。');

  const response = await fetchImpl(attachment.url, {
    signal: AbortSignal.timeout(PDF_DOWNLOAD_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`PDFの取得に失敗しました（HTTP ${response.status}）。`);
  if (Number(response.headers.get('content-length')) > PDF_MAX_BYTES) {
    await response.body?.cancel();
    throw new Error('PDFが25 MiBを超えています。');
  }
  if (!response.body) throw new Error('PDFの取得結果が空です。');

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > PDF_MAX_BYTES) {
        await reader.cancel();
        throw new Error('PDFが25 MiBを超えています。');
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

async function readAttachmentPdf(attachment) {
  return readPdfText(await downloadPdf(attachment));
}

module.exports = { readPdfText, readAttachmentPdf, downloadPdf, renderTextItems };
