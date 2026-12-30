/**
 * Validação de produto e categoria (cadastro completo ou alteração parcial).
 * Código puro (sem node:*): usado pelo servidor e pela página.
 */
import { checkGtin } from './gtin.js';
import { MoneyError, parseMoney } from './money.js';
import { cleanLine, cleanMultiline, slugify } from './text.js';

export const UNITS = { un: 'unidade', kg: 'quilo', g: 'grama', l: 'litro', ml: 'mililitro', m: 'metro', cx: 'caixa', pct: 'pacote', par: 'par' };
export const LIMITS = { name: 120, description: 5000, brand: 60, tags: 15, tag: 30, attributes: 20, attrKey: 30, attrValue: 100, category: 60 };
const FIELDS = ['sku', 'name', 'description', 'categoryId', 'brand', 'price', 'compareAtPrice', 'cost', 'unit', 'barcode', 'weightGrams', 'active', 'tags', 'attributes'];
export const SKU = /^[A-Z0-9][A-Z0-9._-]{1,31}$/;

export class ValidationError extends Error {
  constructor(fields) {
    super('Confira os campos destacados.');
    this.fields = fields;
  }
}

export const normalizeSku = (sku) => String(sku ?? '').trim().toUpperCase().replace(/\s+/g, '-');

function money(value, field, errors, { required = false } = {}) {
  if (value === null || value === undefined || value === '') {
    if (required) errors[field] = 'Informe o preço.';
    return null;
  }
  try {
    return parseMoney(value);
  } catch (error) {
    if (!(error instanceof MoneyError)) throw error;
    errors[field] = error.message;
    return null;
  }
}

/**
 * @param {object} input
 * @param {{ partial?: boolean, current?: object }} [options] current: produto atual (para conferir preços na alteração parcial)
 */
export function validateProduct(input, { partial = false, current = null } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ValidationError({ body: 'Envie um objeto com os dados do produto.' });
  const errors = {};
  const out = {};
  const has = (k) => !partial || Object.hasOwn(input, k);
  const unknown = Object.keys(input).filter((k) => !FIELDS.includes(k) && !['id', 'version'].includes(k));
  if (unknown.length) errors.body = `Campos desconhecidos: ${unknown.join(', ')}.`;

  if (has('sku')) {
    out.sku = normalizeSku(input.sku);
    if (!out.sku) errors.sku = 'Informe o SKU.';
    else if (!SKU.test(out.sku)) errors.sku = 'SKU com 2 a 32 caracteres: letras, números, ponto, hífen ou sublinhado.';
  }
  if (has('name')) {
    out.name = cleanLine(input.name);
    if (out.name.length < 2) errors.name = 'Informe o nome do produto.';
    else if (out.name.length > LIMITS.name) errors.name = `No máximo ${LIMITS.name} caracteres.`;
  }
  if (has('description')) {
    out.description = cleanMultiline(input.description);
    if (out.description.length > LIMITS.description) errors.description = `No máximo ${LIMITS.description} caracteres.`;
  }
  if (has('brand')) {
    out.brand = cleanLine(input.brand);
    if (out.brand.length > LIMITS.brand) errors.brand = `No máximo ${LIMITS.brand} caracteres.`;
  }
  if (has('categoryId')) {
    if (input.categoryId === null || input.categoryId === undefined || input.categoryId === '') out.categoryId = null;
    else if (!Number.isInteger(input.categoryId) || input.categoryId < 1) errors.categoryId = 'Use o id numérico da categoria.';
    else out.categoryId = input.categoryId;
  }
  if (has('price')) out.price = money(input.price, 'price', errors, { required: true });
  if (has('compareAtPrice')) out.compareAtPrice = money(input.compareAtPrice, 'compareAtPrice', errors);
  if (has('cost')) out.cost = money(input.cost, 'cost', errors);
  const price = out.price ?? current?.price;
  const compareAt = Object.hasOwn(out, 'compareAtPrice') ? out.compareAtPrice : current?.compareAtPrice;
  if (compareAt !== null && compareAt !== undefined && price !== null && price !== undefined && compareAt <= price && !errors.price && !errors.compareAtPrice) {
    errors.compareAtPrice = 'O preço "de" precisa ser maior que o preço de venda (é o valor riscado da promoção).';
  }
  if (has('unit')) {
    out.unit = input.unit ?? 'un';
    if (!Object.hasOwn(UNITS, out.unit)) errors.unit = `Use: ${Object.keys(UNITS).join(', ')}.`;
  }
  if (has('barcode')) {
    const raw = String(input.barcode ?? '').trim();
    if (!raw) out.barcode = null;
    else {
      const check = checkGtin(raw);
      if (check.ok) out.barcode = check.code;
      else errors.barcode = check.error;
    }
  }
  if (has('weightGrams')) {
    if (input.weightGrams === null || input.weightGrams === undefined || input.weightGrams === '') out.weightGrams = null;
    else if (!Number.isInteger(input.weightGrams) || input.weightGrams < 0 || input.weightGrams > 1_000_000) errors.weightGrams = 'Peso em gramas, de 0 a 1.000.000.';
    else out.weightGrams = input.weightGrams;
  }
  if (has('active')) {
    if (input.active !== undefined && typeof input.active !== 'boolean') errors.active = 'Use true ou false.';
    out.active = input.active !== false;
  }
  if (has('tags')) {
    const list = input.tags ?? [];
    if (!Array.isArray(list)) errors.tags = 'Envie uma lista.';
    else {
      out.tags = [...new Set(list.map((t) => slugify(t, LIMITS.tag)).filter(Boolean))];
      if (out.tags.length > LIMITS.tags) errors.tags = `No máximo ${LIMITS.tags} etiquetas.`;
    }
  }
  if (has('attributes')) {
    const attrs = input.attributes ?? {};
    if (typeof attrs !== 'object' || Array.isArray(attrs)) errors.attributes = 'Envie um objeto como { "cor": "azul" }.';
    else {
      const entries = Object.entries(attrs).map(([k, v]) => [cleanLine(k), cleanLine(v)]).filter(([k, v]) => k && v);
      if (entries.length > LIMITS.attributes) errors.attributes = `No máximo ${LIMITS.attributes} atributos.`;
      else if (entries.some(([k, v]) => k.length > LIMITS.attrKey || v.length > LIMITS.attrValue)) errors.attributes = `Nome do atributo até ${LIMITS.attrKey} caracteres e valor até ${LIMITS.attrValue}.`;
      else out.attributes = Object.fromEntries(entries);
    }
  }
  if (Object.keys(errors).length) throw new ValidationError(errors);
  return out;
}

export function validateCategory(input, { partial = false } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ValidationError({ body: 'Envie um objeto com name e parentId.' });
  const errors = {};
  const out = {};
  const has = (k) => !partial || Object.hasOwn(input, k);
  const unknown = Object.keys(input).filter((k) => !['name', 'parentId', 'description', 'position'].includes(k));
  if (unknown.length) errors.body = `Campos desconhecidos: ${unknown.join(', ')}.`;
  if (has('name')) {
    out.name = cleanLine(input.name);
    if (!out.name) errors.name = 'Informe o nome da categoria.';
    else if (out.name.length > LIMITS.category) errors.name = `No máximo ${LIMITS.category} caracteres.`;
    else if (!slugify(out.name)) errors.name = 'Use letras ou números no nome.';
  }
  if (has('parentId')) {
    if (input.parentId === null || input.parentId === undefined) out.parentId = null;
    else if (!Number.isInteger(input.parentId) || input.parentId < 1) errors.parentId = 'Use o id numérico da categoria-mãe ou null.';
    else out.parentId = input.parentId;
  }
  if (has('description')) {
    out.description = cleanMultiline(input.description);
    if (out.description.length > 500) errors.description = 'No máximo 500 caracteres.';
  }
  if (Object.hasOwn(input, 'position')) {
    if (!Number.isInteger(input.position) || input.position < 0) errors.position = 'Use um inteiro a partir de 0.';
    else out.position = input.position;
  }
  if (Object.keys(errors).length) throw new ValidationError(errors);
  return out;
}
