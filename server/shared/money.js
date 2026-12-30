/**
 * Dinheiro em centavos (inteiros): nada de 0,1 + 0,2 = 0,30000000000000004.
 * Código puro (sem node:*): usado pelo servidor e pela página.
 */

export const MAX_CENTS = 99_999_999_99; // R$ 99.999.999,99

export class MoneyError extends Error {}

/**
 * Aceita centavos (inteiro), número em reais ou texto brasileiro:
 * 1990 (centavos) | "19,90" | "R$ 1.234,56" | "1234.56" | "1.234" (milhar) | 19.9 (número em reais com { fromReais })
 * @returns {number} centavos
 */
export function parseMoney(input, { fromReais = false } = {}) {
  if (typeof input === 'number') {
    if (!Number.isFinite(input) || input < 0) throw new MoneyError('Use um valor positivo.');
    const cents = fromReais ? Math.round(input * 100) : input;
    if (!Number.isInteger(cents)) throw new MoneyError('Centavos precisam ser um número inteiro.');
    if (cents > MAX_CENTS) throw new MoneyError('Valor alto demais.');
    return cents;
  }
  let s = String(input ?? '').trim().replace(/^R\$\s*/i, '').replace(/\s/g, '');
  if (!s) throw new MoneyError('Informe o valor.');
  if (s.startsWith('-')) throw new MoneyError('Use um valor positivo.');
  if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(s) || /^\d+,\d{1,2}$/.test(s)) s = s.replace(/\./g, '').replace(',', '.'); // 1.234,56 · 19,9
  // Vírgula de milhar (formato americano) só sem ambiguidade: "1,234.56" ou "1,234,567".
  // "12,345" é recusado: em português seria um erro de digitação, e ler como 12 mil multiplicaria o preço.
  else if (/^\d{1,3}(,\d{3})+\.\d{1,2}$/.test(s) || /^\d{1,3}(,\d{3}){2,}$/.test(s)) s = s.replace(/,/g, '');
  else if (!/^\d+(\.\d{1,2})?$/.test(s)) throw new MoneyError('Use um valor como 19,90 ou 1.234,56.');
  const [int, dec = ''] = s.split('.');
  const cents = Number(int) * 100 + Number(dec.padEnd(2, '0'));
  if (cents > MAX_CENTS) throw new MoneyError('Valor alto demais.');
  return cents;
}

const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
/** 123456 → "R$ 1.234,56" (com espaço comum, não o NBSP do Intl). */
export const formatMoney = (cents) => brl.format(cents / 100).replace(/\s/g, ' ');

/** 123456 → "1.234,56" (sem símbolo, para campos e planilhas). */
export const formatDecimal = (cents) => (cents / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Margem sobre o preço e markup sobre o custo, em %. */
export function margin(priceCents, costCents) {
  if (!priceCents || costCents === null || costCents === undefined) return null;
  return { margin: ((priceCents - costCents) / priceCents) * 100, markup: costCents ? ((priceCents - costCents) / costCents) * 100 : null, profitCents: priceCents - costCents };
}

/**
 * Reajuste: aplica o percentual e, se pedido, faz o preço terminar em ,90 / ,99 etc.
 * Vai para o final escolhido mais próximo SEM inverter o sentido do reajuste: num desconto
 * o preço nunca passa do original, num aumento nunca fica abaixo dele. Se não houver final
 * possível nesse sentido (preços de centavos), fica o valor exato do percentual.
 */
export function adjustPrice(cents, percent, ending = null) {
  let next = Math.round(cents * (1 + percent / 100));
  if (ending !== null && next > 0) {
    const reais = Math.floor(next / 100);
    const candidates = [(reais - 1) * 100 + ending, reais * 100 + ending, (reais + 1) * 100 + ending].filter((c) => c >= 0 && (percent > 0 ? c >= cents : c <= cents));
    if (candidates.length) next = candidates.reduce((best, c) => (Math.abs(c - next) < Math.abs(best - next) ? c : best));
  }
  return Math.max(0, Math.min(MAX_CENTS, next));
}
