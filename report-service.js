'use strict';

const { readAttachmentPdf } = require('./pdf-reader');
const { extractReportFields, cleanName, parseFilename, buildTemplate, emptyReport } = require('./report-parser');
const { FALLBACK_THREAD_NAME, getTodayJST, findUniqueThread } = require('./discord-utils');

async function analyzeAttachment(attachment, authorName, readPdf = readAttachmentPdf) {
  const { type, name: filenameName } = parseFilename(attachment.name);
  let extracted = emptyReport();
  let warnings = [];
  let reason = null;
  try {
    const parsed = await readPdf(attachment);
    extracted = extractReportFields(parsed.text);
    warnings = [...parsed.warnings];
  } catch (error) {
    console.error('PDF解析エラー:', error);
    reason = 'PDFを解析できませんでした';
  }
  const recognized = Boolean(extracted.date);
  const name = recognized ? cleanName(extracted.name) || filenameName : null;

  if (!reason && !recognized) reason = 'PDF内に有効な日付がなく、想定フォーマットと判断できませんでした';
  if (!reason && !name) reason = '氏名を特定できませんでした';
  if (!extracted.reportContent) warnings.push('報告内容を抽出できなかったため空欄です。');
  if (!extracted.conclusion) warnings.push('結言を抽出できなかったため空欄です。');

  return {
    attachment, name, reason, warnings,
    template: buildTemplate({
      dateStr: extracted.date || getTodayJST(), type,
      name: name || `(氏名認識失敗: ${authorName})`,
      title: extracted.title, reportContent: extracted.reportContent,
      conclusion: extracted.conclusion,
    }),
  };
}

// ネイティブ転送はメッセージ単位。宛先が異なるPDFを別々の個人スレッドへ
// 転送すると、全添付が混在するため、メッセージ全体をERRORへ回す。
function planDelivery(reports, threads) {
  const fallback = findUniqueThread(threads, FALLBACK_THREAD_NAME);
  const plans = reports.map((report) => {
    const existing = !report.reason && report.name
      ? findUniqueThread(threads, `${report.name}_議事録`)
      : null;
    const thread = existing && !existing.locked ? existing : fallback;
    const reason = report.reason || (!existing || existing.locked
      ? '対応スレッドが存在しない、重複している、またはロックされています' : null);
    return { ...report, thread, reason };
  });

  if (new Set(plans.map((plan) => plan.thread?.id)).size > 1) {
    return plans.map((plan) => ({
      ...plan, thread: fallback,
      reason: '複数の添付PDFの振り分け先が異なるため、誤転送防止のため一括でERRORへ回しました',
    }));
  }
  return plans;
}

module.exports = { analyzeAttachment, planDelivery };
