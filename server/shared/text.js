/**
 * Normalização de texto. Código puro (sem node:*): usado pelo servidor e pela página.
 */

/** "  Conceição  " → "conceicao" (sem acentos, minúsculas, espaços simples). */
export function fold(text) {
  return String(text ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Uma linha: remove caracteres de controle e junta espaços. */
export function cleanLine(text) {
  return String(text ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Texto com várias linhas (notas): remove controles, mantém quebras, no máximo uma linha em branco seguida. */
export function cleanMultiline(text) {
  return String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Letra do índice A–Z ("Ângela" → "A"; "123" ou "Æ" → "#"). */
export function indexLetter(name) {
  const c = fold(name).charAt(0).toUpperCase();
  return c >= 'A' && c <= 'Z' ? c : '#';
}

/** Iniciais para o avatar: "Maria da Silva" → "MS". */
export function initials(name) {
  const words = cleanLine(name)
    .split(' ')
    .filter((w) => w && !/^(d[aeo]s?|e)$/i.test(w));
  if (!words.length) return '?';
  const first = [...words[0]][0];
  const last = words.length > 1 ? [...words.at(-1)][0] : '';
  return (first + last).toUpperCase();
}

/** "Refrigerante Cola 2 L" → "refrigerante-cola-2-l". */
export function slugify(text, max = 80) {
  return fold(text)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '');
}
