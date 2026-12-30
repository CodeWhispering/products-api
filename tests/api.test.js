import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCatalogServer } from '../server/app.js';
import { createCatalog } from '../server/catalog.js';

const KEY = 'chave-de-teste-123456';

async function start({ apiKey = KEY } = {}) {
  const clock = { now: new Date('2026-12-03T13:00:00Z') };
  const catalog = createCatalog(':memory:', { now: () => clock.now });
  const server = createCatalogServer({ catalog, apiKey, rateLimit: { limit: 10_000, windowMs: 60_000 } });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, { body, type, key = apiKey, headers = {} } = {}) => {
    const h = { ...headers };
    if (key) h['X-Api-Key'] = key;
    if (body !== undefined) h['Content-Type'] = type ?? 'application/json';
    const res = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
    const text = await res.text();
    let parsed = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // CSV
    }
    return { status: res.status, headers: res.headers, body: parsed };
  };
  return { catalog, server, call, clock, close: () => new Promise((r) => server.close(r)) };
}

describe('categorias', () => {
  let app;
  beforeAll(async () => (app = await start()));
  afterAll(() => app.close());

  it('árvore com caminho, nível e contagens', async () => {
    const bebidas = (await app.call('POST', '/api/categories', { body: { name: 'Bebidas' } })).body;
    const refri = (await app.call('POST', '/api/categories', { body: { name: 'Refrigerantes', parentId: bebidas.id } })).body;
    await app.call('POST', '/api/categories', { body: { name: 'Sucos', parentId: bebidas.id } });
    await app.call('POST', '/api/categories', { body: { name: 'Mercearia' } });
    await app.call('POST', '/api/products', { body: { sku: 'COLA-2L', name: 'Refrigerante cola 2 L', price: '9,99', categoryId: refri.id } });
    await app.call('POST', '/api/products', { body: { sku: 'AGUA-500', name: 'Água mineral 500 ml', price: '2,50', categoryId: bebidas.id } });
    const tree = (await app.call('GET', '/api/categories')).body.items;
    expect(tree.map((c) => [c.path.join(' › '), c.depth, c.productCount, c.totalCount])).toEqual([
      ['Bebidas', 1, 1, 2],
      ['Bebidas › Refrigerantes', 2, 1, 1],
      ['Bebidas › Sucos', 2, 0, 0],
      ['Mercearia', 1, 0, 0],
    ]);
    expect(refri).toMatchObject({ slug: 'refrigerantes', parentId: bebidas.id });
  });

  it('nome repetido no mesmo nível, ciclo e profundidade máxima', async () => {
    const tree = (await app.call('GET', '/api/categories')).body.items;
    const bebidas = tree.find((c) => c.name === 'Bebidas');
    const refri = tree.find((c) => c.name === 'Refrigerantes');
    expect((await app.call('POST', '/api/categories', { body: { name: 'refrigerantes', parentId: bebidas.id } })).status).toBe(409);
    expect((await app.call('PATCH', `/api/categories/${bebidas.id}`, { body: { parentId: refri.id } })).body.error.details.parentId).toMatch(/dentro dela mesma/);
    let parent = refri.id;
    for (const name of ['Cola', 'Zero']) parent = (await app.call('POST', '/api/categories', { body: { name, parentId: parent } })).body.id;
    expect((await app.call('POST', '/api/categories', { body: { name: 'Lata', parentId: parent } })).body.error.details.parentId).toBe('No máximo 4 níveis de categoria.');
    // Mover a subárvore de 3 níveis para dentro de Sucos (nível 2) passaria de 4
    const sucos = tree.find((c) => c.name === 'Sucos');
    expect((await app.call('PATCH', `/api/categories/${refri.id}`, { body: { parentId: sucos.id } })).body.error.details.parentId).toBe('Assim a árvore passaria de 4 níveis.');
  });

  it('apagar com conteúdo exige destino e move tudo', async () => {
    const tree = (await app.call('GET', '/api/categories')).body.items;
    const bebidas = tree.find((c) => c.name === 'Bebidas');
    const mercearia = tree.find((c) => c.name === 'Mercearia');
    const blocked = await app.call('DELETE', `/api/categories/${bebidas.id}`);
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.details).toEqual({ products: 1, children: 2 });
    expect((await app.call('DELETE', `/api/categories/${bebidas.id}?moveTo=${tree.find((c) => c.name === 'Sucos').id}`)).body.error.details.moveTo).toBe('Escolha uma categoria fora da que será apagada.');
    expect((await app.call('DELETE', `/api/categories/${bebidas.id}?moveTo=${mercearia.id}`)).body).toEqual({ movedProducts: 1, movedCategories: 2 });
    const after = (await app.call('GET', '/api/categories')).body.items;
    expect(after.map((c) => c.path.join(' › '))).toEqual(['Mercearia', 'Mercearia › Refrigerantes', 'Mercearia › Refrigerantes › Cola', 'Mercearia › Refrigerantes › Cola › Zero', 'Mercearia › Sucos']);
    expect((await app.call('GET', '/api/products/sku/agua-500')).body.categoryPath).toEqual(['Mercearia']);
  });
});

describe('produtos', () => {
  let app;
  let ids = {};
  beforeAll(async () => {
    app = await start();
    const cafe = (await app.call('POST', '/api/categories', { body: { name: 'Café' } })).body;
    const graos = (await app.call('POST', '/api/categories', { body: { name: 'Em grãos', parentId: cafe.id } })).body;
    const higiene = (await app.call('POST', '/api/categories', { body: { name: 'Higiene' } })).body;
    ids = { cafe: cafe.id, graos: graos.id, higiene: higiene.id };
    const items = [
      { sku: 'CAF-500', name: 'Café torrado e moído 500 g', brand: 'Serra Alta', price: '19,90', compareAtPrice: '24,90', cost: '12,40', categoryId: cafe.id, barcode: '7891000315507', tags: ['tradicional'] },
      { sku: 'CAF-GR-1K', name: 'Café em grãos 1 kg', brand: 'Serra Alta', price: '64,90', cost: '41,00', categoryId: graos.id, unit: 'pct', tags: ['especial', 'tradicional'] },
      { sku: 'CAF-GR-250', name: 'Café em grãos especial 250 g', brand: 'Moenda', price: '32,00', categoryId: graos.id, tags: ['especial'] },
      { sku: 'SAB-90', name: 'Sabonete de glicerina 90 g', brand: 'Pura', price: '3,49', categoryId: higiene.id, active: false },
    ];
    for (const p of items) {
      const r = await app.call('POST', '/api/products', { body: p });
      if (r.status !== 201) throw new Error(JSON.stringify(r.body));
    }
  });
  afterAll(() => app.close());

  it('cria com preços em centavos, caminho da categoria e ETag', async () => {
    const r = await app.call('POST', '/api/products', { body: { sku: 'chá-x', name: 'Chá', price: 500 } });
    expect(r.body.error.details.sku).toMatch(/^SKU com 2 a 32/);
    const ok = await app.call('POST', '/api/products', { body: { sku: 'cha-mate-250', name: 'Chá mate 250 g', price: 899, weightGrams: 250, attributes: { sabor: 'natural' } } });
    expect(ok.status).toBe(201);
    expect(ok.headers.get('etag')).toBe('"1"');
    expect(ok.headers.get('location')).toBe(`/api/products/${ok.body.id}`);
    expect(ok.body).toMatchObject({ sku: 'CHA-MATE-250', slug: 'cha-mate-250-g', price: 899, onSale: false, categoryPath: [], unit: 'un', active: true, version: 1 });
    const cafe = (await app.call('GET', '/api/products/sku/CAF-500')).body;
    expect(cafe).toMatchObject({ price: 1990, compareAtPrice: 2490, cost: 1240, onSale: true, categoryPath: ['Café'], barcode: '7891000315507' });
  });

  it('SKU e código de barras únicos; categoria precisa existir', async () => {
    expect((await app.call('POST', '/api/products', { body: { sku: 'caf-500', name: 'Outro', price: 100 } })).body.error).toMatchObject({ code: 'sku_taken', message: 'O SKU CAF-500 já é do produto "Café torrado e moído 500 g".' });
    expect((await app.call('POST', '/api/products', { body: { sku: 'NOVO-1', name: 'Outro', price: 100, barcode: '7891000315507' } })).body.error.code).toBe('barcode_taken');
    expect((await app.call('POST', '/api/products', { body: { sku: 'NOVO-1', name: 'Outro', price: 100, categoryId: 999 } })).body.error.details).toEqual({ categoryId: 'Categoria 999 não existe.' });
  });

  it('busca sem acento, filtros por categoria (com subcategorias), marca, preço, promoção e etiqueta', async () => {
    const skus = async (qs) => (await app.call('GET', `/api/products?${qs}`)).body.items.map((p) => p.sku);
    expect(await skus('q=cafe graos')).toEqual(['CAF-GR-1K', 'CAF-GR-250']);
    expect(await skus('q=7891000315507')).toEqual(['CAF-500']);
    expect(await skus(`category=${ids.cafe}`)).toEqual(['CAF-GR-1K', 'CAF-GR-250', 'CAF-500']);
    expect(await skus(`category=${ids.graos}&sort=price_desc`)).toEqual(['CAF-GR-1K', 'CAF-GR-250']);
    expect(await skus('category=none')).toEqual(['CHA-MATE-250']);
    expect(await skus('brand=serra alta&sort=price_asc')).toEqual(['CAF-500', 'CAF-GR-1K']);
    expect(await skus('minPrice=2000&maxPrice=6000')).toEqual(['CAF-GR-250']);
    expect(await skus('onSale=true')).toEqual(['CAF-500']);
    expect(await skus('active=false')).toEqual(['SAB-90']);
    expect(await skus('tag=especial')).toEqual(['CAF-GR-1K', 'CAF-GR-250']);
    expect((await app.call('GET', '/api/products?minPrice=19,90')).status).toBe(400);
    expect((await app.call('GET', '/api/products?sort=preco')).status).toBe(400);
  });

  it('facetas: marcas (ignorando o próprio filtro de marca), etiquetas e faixa de preço', async () => {
    const r = (await app.call('GET', `/api/products?category=${ids.cafe}&brand=Moenda`)).body;
    expect(r.items.map((p) => p.sku)).toEqual(['CAF-GR-250']);
    expect(r.facets.brands).toEqual([
      { name: 'Serra Alta', count: 2 },
      { name: 'Moenda', count: 1 },
    ]);
    expect(r.facets.price).toEqual({ min: 3200, max: 3200 });
    expect((await app.call('GET', `/api/products?category=${ids.cafe}`)).body.facets.tags).toEqual([
      { name: 'especial', count: 2 },
      { name: 'tradicional', count: 2 },
    ]);
    const page = await app.call('GET', '/api/products?pageSize=2&page=3&sort=sku');
    expect(page.body).toMatchObject({ total: 5, pages: 3, page: 3 });
    expect(page.headers.get('x-total-count')).toBe('5');
  });

  it('edição concorrente: If-Match antigo recebe 412 com o produto atual; 304 com If-None-Match', async () => {
    const p = (await app.call('GET', '/api/products/sku/CAF-GR-250')).body;
    const a = await app.call('PATCH', `/api/products/${p.id}`, { body: { price: '34,90' }, headers: { 'If-Match': '"1"' } });
    expect(a.headers.get('etag')).toBe('"2"');
    const b = await app.call('PATCH', `/api/products/${p.id}`, { body: { name: 'Outro nome' }, headers: { 'If-Match': '"1"' } });
    expect(b.status).toBe(412);
    expect(b.body.error.details.current).toMatchObject({ price: 3490, version: 2 });
    expect((await app.call('GET', `/api/products/${p.id}`, { headers: { 'If-None-Match': '"2"' } })).status).toBe(304);
    expect((await app.call('PATCH', `/api/products/${p.id}`, { body: { compareAtPrice: '30,00' } })).body.error.details.compareAtPrice).toMatch(/maior que o preço/);
  });

  it('histórico registra cada mudança de preço com o motivo', async () => {
    const p = (await app.call('GET', '/api/products/sku/CAF-GR-250')).body;
    app.clock.now = new Date('2026-12-05T13:00:00Z');
    await app.call('PATCH', `/api/products/${p.id}`, { body: { cost: '20,00' } });
    await app.call('PATCH', `/api/products/${p.id}`, { body: { name: 'Café em grãos especial 250 g (lote novo)' } }); // sem mudança de preço
    const h = (await app.call('GET', `/api/products/${p.id}/price-history`)).body.items;
    expect(h.map((x) => [x.price, x.cost, x.reason])).toEqual([
      [3200, null, 'create'],
      [3490, null, 'edit'],
      [3490, 2000, 'edit'],
    ]);
  });

  it('reajuste em lote: prévia, final ,90, promoção acompanha e histórico "bulk"', async () => {
    const preview = (await app.call('POST', '/api/products/bulk-price', { body: { filter: { category: ids.cafe }, percent: 10, ending: 90, dryRun: true } })).body;
    expect(preview).toMatchObject({ dryRun: true, matched: 3, changed: 3 });
    expect(preview.items.map((i) => [i.sku, i.from, i.to, i.compareAtTo])).toEqual([
      ['CAF-GR-1K', 6490, 7090, null], // 71,39 → 70,90 (o ,90 mais perto)
      ['CAF-GR-250', 3490, 3790, null],
      ['CAF-500', 1990, 2190, 2690], // preço "de": 27,39 → 26,90
    ]);
    expect((await app.call('GET', '/api/products/sku/CAF-500')).body.price).toBe(1990);
    await app.call('POST', '/api/products/bulk-price', { body: { filter: { category: ids.cafe }, percent: 10, ending: 90 } });
    const cafe = (await app.call('GET', '/api/products/sku/CAF-500')).body;
    expect(cafe).toMatchObject({ price: 2190, compareAtPrice: 2690, version: 2 });
    expect((await app.call('GET', `/api/products/${cafe.id}/price-history`)).body.items.at(-1).reason).toBe('bulk');
    expect((await app.call('POST', '/api/products/bulk-price', { body: { percent: 900 } })).body.error.details).toEqual({ percent: 'Use um percentual entre -90 e 500.' });
  });

  it('chave de escrita: leitura pública, escrita só com X-Api-Key', async () => {
    expect((await app.call('GET', '/api/products', { key: '' })).status).toBe(200);
    expect((await app.call('POST', '/api/products', { key: '', body: { sku: 'X1', name: 'X1', price: 1 } })).body.error.code).toBe('missing_key');
    expect((await app.call('POST', '/api/products', { key: 'errada', body: { sku: 'X1', name: 'X1', price: 1 } })).body.error.code).toBe('invalid_key');
    const bearer = await app.call('DELETE', `/api/products/${(await app.call('GET', '/api/products/sku/CHA-MATE-250')).body.id}`, { key: '', headers: { Authorization: `Bearer ${KEY}` } });
    expect(bearer.status).toBe(204);
    expect((await app.call('GET', '/api/health', { key: '' })).body).toMatchObject({ status: 'ok', writeProtected: true, products: 4, onSale: 1, categories: 3 });
  });
});

describe('planilha', () => {
  let app;
  beforeAll(async () => {
    app = await start({ apiKey: '' });
    const cat = (await app.call('POST', '/api/categories', { body: { name: 'Bebidas' } })).body;
    await app.call('POST', '/api/products', { body: { sku: 'COLA-2L', name: 'Refrigerante cola 2 L', brand: 'Gelada', price: '9,99', compareAtPrice: '11,49', categoryId: cat.id, tags: ['festa'], description: 'Garrafa PET; "retornável" não' } });
  });
  afterAll(() => app.close());

  it('exporta no formato do Excel brasileiro', async () => {
    const r = await app.call('GET', '/api/export.csv');
    expect(r.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(r.headers.get('content-disposition')).toMatch(/^attachment; filename="produtos-\d{4}-\d{2}-\d{2}\.csv"$/);
    const [head, row] = r.body.replace(/^﻿/, '').split('\r\n');
    expect(head).toBe('SKU;Nome;Categoria;Marca;Preço;Preço de;Custo;Unidade;Código de barras;Peso (g);Ativo;Etiquetas;Descrição');
    expect(row).toBe('COLA-2L;Refrigerante cola 2 L;Bebidas;Gelada;9,99;11,49;;un;;;sim;festa;"Garrafa PET; ""retornável"" não"');
  });

  it('importa: prévia sem gravar, atualiza pelo SKU, cria categorias pelo caminho e aponta erros por linha', async () => {
    const csv = [
      'SKU;Nome;Categoria;Marca;Preço;Preço de;Custo;Unidade;Código de barras;Ativo;Etiquetas',
      'COLA-2L;Refrigerante cola 2 L;Bebidas;Gelada;10,49;11,49;6,20;un;;sim;festa',
      'GUA-350;Guaraná lata 350 ml;Bebidas > Refrigerantes > Lata;Gelada;4,29;;2,10;un;7891000315507;sim;lata | festa',
      'ERR-1;Produto com preço errado;;;dez reais;;;un;;sim;',
      ';Sem SKU;;;1,00;;;un;;sim;',
      'COLA-2L-X;Item com EAN errado;;;5,00;;;un;7891000315508;sim;',
    ].join('\n');
    const preview = await app.call('POST', '/api/import?dryRun=true', { body: csv, type: 'text/csv' });
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({ dryRun: true, total: 4, created: 1, updated: 1, unchanged: 0, categoriesCreated: ['Bebidas › Refrigerantes', 'Bebidas › Refrigerantes › Lata'] });
    expect(preview.body.invalid).toEqual([
      { line: 4, sku: 'ERR-1', message: 'Use um valor como 19,90 ou 1.234,56.' },
      { line: 5, sku: '', message: 'Linha sem SKU ignorada.' },
      { line: 6, sku: 'COLA-2L-X', message: 'Dígito verificador não confere (o último dígito deveria ser 7).' },
    ]);
    expect((await app.call('GET', '/api/categories')).body.items).toHaveLength(1); // nada foi gravado
    const done = await app.call('POST', '/api/import', { body: csv, type: 'text/csv' });
    expect(done.status).toBe(201);
    expect((await app.call('GET', '/api/products/sku/COLA-2L')).body).toMatchObject({ price: 1049, cost: 620, version: 2 });
    expect((await app.call('GET', '/api/products/sku/GUA-350')).body).toMatchObject({ categoryPath: ['Bebidas', 'Refrigerantes', 'Lata'], tags: ['lata', 'festa'], barcode: '7891000315507' });
    // Reimportar a mesma planilha não muda nada
    expect((await app.call('POST', '/api/import', { body: csv, type: 'text/csv' })).body).toMatchObject({ created: 0, updated: 0, unchanged: 2 });
  });

  it('ida e volta: exportar e importar de novo não altera nada', async () => {
    const csv = (await app.call('GET', '/api/export.csv')).body;
    expect((await app.call('POST', '/api/import', { body: csv, type: 'text/csv' })).body).toMatchObject({ updated: 0, unchanged: 2, invalid: [] });
  });

  it('recusa tipo errado, arquivo vazio e planilha sem SKU', async () => {
    expect((await app.call('POST', '/api/import', { body: 'x', type: 'text/plain' })).status).toBe(415);
    expect((await app.call('POST', '/api/import', { body: '  ', type: 'text/csv' })).status).toBe(400);
    expect((await app.call('POST', '/api/import', { body: 'Nome;Preço\nX;1,00', type: 'text/csv' })).body.error.message).toMatch(/coluna SKU/);
    expect((await app.call('GET', '/api/health')).body.writeProtected).toBe(false);
    expect(Object.keys((await app.call('GET', '/api/openapi.json')).body.paths)).toContain('/api/products/bulk-price');
  });
});
