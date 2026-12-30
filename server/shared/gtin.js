/**
 * Código de barras GTIN (EAN-8, UPC-A/GTIN-12, EAN-13, GTIN-14) com dígito verificador (módulo 10).
 * Código puro (sem node:*): usado pelo servidor e pela página.
 */

export function gtinCheckDigit(body) {
  let sum = 0;
  // Da direita para a esquerda, pesos alternados 3 e 1 (sem contar o dígito verificador)
  for (let i = 0; i < body.length; i += 1) sum += Number(body[body.length - 1 - i]) * (i % 2 === 0 ? 3 : 1);
  return (10 - (sum % 10)) % 10;
}

/**
 * @returns {{ ok: true, code: string, type: string } | { ok: false, error: string }}
 */
export function checkGtin(input) {
  const code = String(input ?? '').replace(/[\s-]/g, '');
  if (!/^\d+$/.test(code)) return { ok: false, error: 'O código de barras tem só números.' };
  const type = { 8: 'EAN-8', 12: 'UPC-A', 13: 'EAN-13', 14: 'GTIN-14' }[code.length];
  if (!type) return { ok: false, error: 'O código de barras tem 8, 12, 13 ou 14 dígitos.' };
  if (/^0+$/.test(code)) return { ok: false, error: 'Código de barras inválido.' };
  const expected = gtinCheckDigit(code.slice(0, -1));
  if (Number(code.at(-1)) !== expected) return { ok: false, error: `Dígito verificador não confere (o último dígito deveria ser ${expected}).` };
  return { ok: true, code, type };
}
