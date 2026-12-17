'use strict';

// Adobe/Microsoft Symbol の文字コードと Unicode ギリシャ文字の対応。
// J・V・j・v は通常のアルファベットとは異なる字形（ϑ・ς・ϕ・ϖ）。
const LATIN = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const GREEK = 'ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖαβχδεφγηιϕκλμνοπθρστυϖωξψζ';
const SYMBOL_GREEK = new Map([...LATIN].map((char, index) => [char, GREEK[index]]));

// PDF の埋め込みサブセット接頭辞（例: ABCDEF+SymbolMT）を除去。
// Segoe UI Symbol など、Unicode 対応の別フォントは対象外にする。
function isSymbolFont(fontName) {
  const name = String(fontName || '').replace(/^[A-Z]{6}\+/, '').replace(/[\s,_-]/g, '');
  return /^(?:symbol|symbolmt|symbolps)(?:regular|roman|bold|italic|oblique|bolditalic)?$/i.test(name);
}

function repairSymbolText(text, fontName) {
  if (!isSymbolFont(fontName)) return text;

  return Array.from(text, (char) => {
    // Windows Symbol の私用領域 U+F041〜F07A も同じ表で復元する。
    const code = char.codePointAt(0);
    const source = code >= 0xF000 && code <= 0xF0FF
      ? String.fromCodePoint(code - 0xF000)
      : char;
    if (SYMBOL_GREEK.has(source)) return SYMBOL_GREEK.get(source);

    // PDF の標準 Symbol マップで混在しやすい互換文字を統一する。
    // ASCII 以外の一般数学記号は原文のまま維持する。
    return ({ 'µ': 'μ', 'Ω': 'Ω', '∆': 'Δ' })[char] || char;
  }).join('');
}

// 読み取り不能な文字を憶測で補わず、利用者に確認を促す。
function hasUnresolvedCharacters(text) {
  return /[\uFFFD\uE000-\uF8FF]|[\u{F0000}-\u{FFFFD}\u{100000}-\u{10FFFD}]/u.test(text);
}

module.exports = { isSymbolFont, repairSymbolText, hasUnresolvedCharacters };
