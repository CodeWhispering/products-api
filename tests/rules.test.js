import { describe, expect, it } from 'vitest';
import { checkGtin, gtinCheckDigit } from '../server/shared/gtin.js';
import { adjustPrice, formatDecimal, formatMoney, margin, parseMoney } from '../server/shared/money.js';
import { ValidationError, normalizeSku, validateCategory, validateProduct } from '../server/shared/product.js';
import { slugify } from '../server/shared/text.js';

const err = (fn) => {
  try {
    fn();
  } catch (e) {
    return e instanceof ValidationError ? e.fields : e.message;
  }
  return null;
};

describe('dinheiro em centavos', () => {
  it('lê os formatos que as pessoas digitam', () => {
    expect(parseMoney('19,90')).toBe(1990);
    expect(parseMoney('R$ 1.234,56')).toBe(123456);
    expect(parseMoney('1.234')).toBe(123400);
    expect(parseMoney('1234.5')).toBe(123450);
    expect(parseMoney('1,234.56')).toBe(123456);
    expect(parseMoney(1990)).toBe(1990);
    expect(parseMoney(19.9, { fromReais: true })).toBe(1990);
    expect(() => parseMoney('-5')).toThrow('positivo');
    expect(() => parseMoney('12,345')).toThrow('19,90');
    expect(() => parseMoney(19.9)).toThrow('inteiro');
    expect(() => parseMoney('999999999,99')).toThrow('alto');
  });

  it('formata e calcula margem', () => {
    expect(formatMoney(123456)).toBe('R$ 1.234,56');
    expect(formatDecimal(5)).toBe('0,05');
    expect(margin(2000, 1500)).toEqual({ margin: 25, markup: (500 / 1500) * 100, profitCents: 500 });
    expect(margin(2000, null)).toBeNull();
  });

  it('reajuste com final de centavos escolhido', () => {
    expect(adjustPrice(1990, 10)).toBe(2189);
    expect(adjustPrice(1990, 10, 90)).toBe(2190);
    expect(adjustPrice(1000, 10, 99)).toBe(1099);
    expect(adjustPrice(899, -10, 99)).toBe(799);
    expect(adjustPrice(500, -50, 90)).toBe(290);
    expect(adjustPrice(1995, 0, 90)).toBe(1990); // 0% só acerta o final, para baixo
    // Desconto nunca deixa o preço mais caro: R$ 0,50 com -90% não vira R$ 0,90
    expect(adjustPrice(50, -90, 90)).toBe(5);
    expect(adjustPrice(1990, 1, 90)).toBe(1990); // aumento nunca abaixo do original
  });
});

describe('código de barras GTIN', () => {
  it('confere o dígito verificador', () => {
    expect(checkGtin('7891000315507')).toEqual({ ok: true, code: '7891000315507', type: 'EAN-13' });
    expect(checkGtin('7891000 31550-7')).toMatchObject({ ok: true });
    expect(checkGtin('96385074')).toMatchObject({ ok: true, type: 'EAN-8' });
    expect(checkGtin('036000291452')).toMatchObject({ ok: true, type: 'UPC-A' });
    expect(checkGtin('17891000315504')).toMatchObject({ ok: true, type: 'GTIN-14' });
    expect(checkGtin('7891000315508')).toEqual({ ok: false, error: 'Dígito verificador não confere (o último dígito deveria ser 7).' });
    expect(checkGtin('12345')).toMatchObject({ ok: false });
    expect(checkGtin('0000000000000')).toMatchObject({ ok: false });
    expect(gtinCheckDigit('789100031550')).toBe(7);
  });
});

describe('validação de produto', () => {
  const base = { sku: 'ref-001', name: 'Café torrado 500 g', price: '19,90' };

  it('normaliza e completa padrões', () => {
    expect(validateProduct({ ...base, tags: ['Café Especial', 'café especial', 'grãos'], attributes: { ' Torra ': 'média', vazio: '' } })).toEqual({
      sku: 'REF-001',
      name: 'Café torrado 500 g',
      description: '',
      brand: '',
      categoryId: null,
      price: 1990,
      compareAtPrice: null,
      cost: null,
      unit: 'un',
      barcode: null,
      weightGrams: null,
      active: true,
      tags: ['cafe-especial', 'graos'],
      attributes: { Torra: 'média' },
    });
    expect(normalizeSku(' abc 12 ')).toBe('ABC-12');
    expect(slugify('Refrigerante Cola 2 L')).toBe('refrigerante-cola-2-l');
  });

  it('junta os erros por campo', () => {
    expect(err(() => validateProduct({ sku: 'x', name: '', price: 'abc', compareAtPrice: '10,00', unit: 'litros', barcode: '7891000315508', weightGrams: -1, cor: 'azul' }))).toEqual({
      body: 'Campos desconhecidos: cor.',
      sku: 'SKU com 2 a 32 caracteres: letras, números, ponto, hífen ou sublinhado.',
      name: 'Informe o nome do produto.',
      price: 'Use um valor como 19,90 ou 1.234,56.',
      unit: 'Use: un, kg, g, l, ml, m, cx, pct, par.',
      barcode: 'Dígito verificador não confere (o último dígito deveria ser 7).',
      weightGrams: 'Peso em gramas, de 0 a 1.000.000.',
    });
    expect(err(() => validateProduct({ ...base, compareAtPrice: '19,90' }))).toEqual({ compareAtPrice: 'O preço "de" precisa ser maior que o preço de venda (é o valor riscado da promoção).' });
  });

  it('alteração parcial confere o preço "de" contra o preço atual', () => {
    expect(validateProduct({ compareAtPrice: 2490 }, { partial: true, current: { price: 1990 } })).toEqual({ compareAtPrice: 2490 });
    expect(err(() => validateProduct({ price: 2990 }, { partial: true, current: { price: 1990, compareAtPrice: 2490 } }))).toHaveProperty('compareAtPrice');
  });

  it('categoria', () => {
    expect(validateCategory({ name: '  Bebidas  ' })).toEqual({ name: 'Bebidas', parentId: null, description: '' });
    expect(err(() => validateCategory({ name: '!!!', parentId: 'x' }))).toEqual({ name: 'Use letras ou números no nome.', parentId: 'Use o id numérico da categoria-mãe ou null.' });
  });
});
