/**
 * Planilha de produtos (CSV com ";" e BOM, abre direto no Excel em português).
 *
 * Exportar → editar no Excel → importar de volta atualiza pelo SKU. Regra simples e previsível:
 * toda coluna que existe na planilha vale; célula vazia limpa o campo opcional.
 */
import { csvCell, parseCsv } from './csv-core.js';
import { formatDecimal } from './shared/money.js';
import { fold } from './shared/text.js';

export const COLUMNS = ['SKU', 'Nome', 'Categoria', 'Marca', 'Preço', 'Preço de', 'Custo', 'Unidade', 'Código de barras', 'Peso (g)', 'Ativo', 'Etiquetas', 'Descrição'];

const money = (cents) => (cents === null || cents === undefined ? '' : formatDecimal(cents));

export function productsToCsv(products) {
  const lines = [COLUMNS.join(';')];
  for (const p of products) {
    lines.push(
      [p.sku, p.name, p.categoryPath.join(' > '), p.brand, money(p.price), money(p.compareAtPrice), money(p.cost), p.unit, p.barcode ?? '', p.weightGrams ?? '', p.active ? 'sim' : 'não', p.tags.join(' | '), p.description].map(csvCell).join(';'),
    );
  }
  return `﻿${lines.join('\r\n')}\r\n`;
}

const ALIASES = {
  sku: ['sku', 'codigo', 'cod', 'referencia', 'ref'],
  name: ['nome', 'name', 'produto', 'titulo'],
  category: ['categoria', 'category', 'departamento'],
  brand: ['marca', 'brand', 'fabricante'],
  price: ['preco', 'price', 'valor', 'preco de venda', 'preco venda'],
  compareAtPrice: ['preco de', 'preco_de', 'compare at price', 'preco antigo', 'preco original'],
  cost: ['custo', 'cost', 'preco de custo'],
  unit: ['unidade', 'unit', 'un', 'und'],
  barcode: ['codigo de barras', 'ean', 'gtin', 'barcode', 'cod barras'],
  weightGrams: ['peso (g)', 'peso', 'peso g', 'weight'],
  active: ['ativo', 'active', 'status', 'situacao'],
  tags: ['etiquetas', 'tags', 'palavras-chave'],
  description: ['descricao', 'description', 'detalhes'],
};

const clean = (v) => String(v ?? '').replace(/^'(?=[=+\-@])/, '').trim();

function parseActive(value) {
  const v = fold(value);
  if (['sim', 's', 'true', '1', 'ativo', 'yes', 'y'].includes(v)) return true;
  if (['nao', 'n', 'false', '0', 'inativo', 'no'].includes(v)) return false;
  return undefined;
}

/**
 * @returns {{ rows: { line: number, product: object, categoryPath: string[] }[], errors: { line: number, message: string }[] }}
 */
export function parseProductsCsv(text) {
  const table = parseCsv(text);
  if (!table.length) return { rows: [], errors: [{ line: 1, message: 'Arquivo vazio.' }] };
  const header = table[0].map((h) => fold(h));
  const col = Object.fromEntries(Object.entries(ALIASES).map(([key, names]) => [key, header.findIndex((h) => names.includes(h))]));
  if (col.sku === -1) return { rows: [], errors: [{ line: 1, message: 'Não encontrei a coluna SKU. Use o cabeçalho da exportação (SKU;Nome;Categoria;…).' }] };

  const rows = [];
  const errors = [];
  table.slice(1).forEach((cells, i) => {
    const line = i + 2;
    const at = (key) => (col[key] >= 0 ? clean(cells[col[key]]) : undefined);
    const product = { sku: at('sku') };
    if (!product.sku) {
      errors.push({ line, message: 'Linha sem SKU ignorada.' });
      return;
    }
    if (at('name') !== undefined) product.name = at('name');
    if (at('brand') !== undefined) product.brand = at('brand');
    if (at('description') !== undefined) product.description = at('description');
    if (at('price') !== undefined) product.price = at('price');
    for (const key of ['compareAtPrice', 'cost', 'barcode']) if (at(key) !== undefined) product[key] = at(key) || null;
    if (at('unit') !== undefined) product.unit = fold(at('unit')) || 'un';
    if (at('weightGrams') !== undefined) {
      const w = at('weightGrams').replace(/\./g, '');
      product.weightGrams = w === '' ? null : /^\d+$/.test(w) ? Number(w) : w;
    }
    if (at('active') !== undefined && at('active') !== '') {
      const active = parseActive(at('active'));
      product.active = active === undefined ? at('active') : active;
    }
    if (at('tags') !== undefined) product.tags = at('tags').split(/\s*[|,;]\s*/).filter(Boolean);
    const categoryPath = at('category') ? at('category').split(/\s*(?:>|›|\/)\s*/).filter(Boolean) : [];
    rows.push({ line, product, categoryPath });
  });
  return { rows, errors };
}
