const CJK_RUN =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;

export const HIDDEN = '[已隐藏的疑似密钥]';

/** 全角半角、大小写视为相同。 */
export function normalize(text: string): string {
  return text.normalize('NFKC').toLowerCase();
}

/** 把连续的中日韩文字切成相邻两个字，其他文字保持原样。 */
export function indexText(text: string): string {
  return normalize(text).replace(CJK_RUN, (run) => {
    const chars = [...run];
    if (chars.length === 1) return ` ${run} `;
    const pairs = chars.slice(0, -1).map((char, i) => char + chars[i + 1]);
    return ` ${pairs.join(' ')} `;
  });
}

export function splitTerms(query: string): string[] {
  return [...new Set(normalize(query).split(/\s+/).filter(Boolean))].slice(0, 20);
}

/** 生成 FTS5 查询。每个词都是一个短语，最后一段支持只输入开头。 */
export function ftsQuery(terms: string[], join: 'AND' | 'OR'): string {
  return terms
    .map((term) => indexText(term).trim().replace(/\s+/g, ' '))
    .filter((term) => /[\p{L}\p{N}]/u.test(term))
    .map((term) => `"${term.replaceAll('"', '""')}"*`)
    .join(` ${join} `);
}

const SECRET_WORD =
  '(?:[\\w-]*(?:password|passwd|secret|token|api[_-]?key|access[_-]?key)|密码|口令|密钥)';

const RULES: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, HIDDEN],
  [/((?:private[ _-]?key|seed phrase|mnemonic|私钥|助记词)["']?\s*(?:[:=：]|是)\s*)[^\n]+/gi, `$1${HIDDEN}`],
  [/\b(?:sk|rk|pk)[-_][A-Za-z0-9_-]{16,}/g, HIDDEN],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}|\bglpat-[A-Za-z0-9_-]{16,}/g, HIDDEN],
  [/\bxox[a-z]-[A-Za-z0-9-]{10,}|\bnpm_[A-Za-z0-9]{30,}/g, HIDDEN],
  [/\bAKIA[0-9A-Z]{16}\b|\bAIza[0-9A-Za-z_-]{30,}/g, HIDDEN],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, HIDDEN],
  [/\b(Bearer\s+)[A-Za-z0-9._~+/-]{16,}=*/gi, `$1${HIDDEN}`],
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:)[^\s@/]+(@)/gi, `$1${HIDDEN}$2`],
  [
    new RegExp(
      `(${SECRET_WORD}["']?\\s*[:=：]\\s*["']?)(?!process\\.env|os\\.environ|import\\.meta|[$<\\[])[\\x21\\x23-\\x26\\x28-\\x2b\\x2d-\\x3a\\x3c-\\x7e]{8,}`,
      'gi',
    ),
    `$1${HIDDEN}`,
  ],
];

/** 隐藏常见格式的密钥。只能降低风险，不能保证找出全部。 */
export function redact(text: string): string {
  return RULES.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement), text);
}

/** 截取第一个匹配词附近的内容，用于搜索结果。 */
export function snippet(body: string, terms: string[], size = 200): string {
  const flat = body.replace(/\s+/g, ' ').trim();
  if (flat.length <= size) return flat;
  const lower = flat.toLowerCase();
  const hits = terms.map((term) => lower.indexOf(term)).filter((at) => at >= 0);
  const start = Math.max(0, (hits.length ? Math.min(...hits) : 0) - Math.floor(size / 4));
  const end = Math.min(flat.length, start + size);
  return `${start > 0 ? '…' : ''}${flat.slice(start, end)}${end < flat.length ? '…' : ''}`;
}
