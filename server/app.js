/**
 * API do catálogo (Gôndola).
 *
 * Leitura é pública (outros sistemas, como o controle de estoque, consultam o catálogo).
 * Escrita exige a chave API_KEY (X-Api-Key ou Bearer) quando ela está definida.
 * Produtos têm ETag "versão": PATCH com If-Match não sobrescreve a edição de outra pessoa.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { SORTS } from './catalog.js';
import { HttpError, createHttpServer, createRouter, intParam, readJson, readText, sendJson, sendText } from './http.js';
import { openApiSpec } from './openapi.js';
import { parseProductsCsv, productsToCsv } from './products-csv.js';
import { normalizeSku } from './shared/product.js';

const digest = (s) => createHash('sha256').update(String(s)).digest();

function parseId(raw, what = 'id') {
  if (!/^\d{1,9}$/.test(String(raw))) throw new HttpError(400, 'invalid_id', `O ${what} deve ser um número inteiro.`);
  return Number(raw);
}

export function parseIfMatch(header) {
  if (header === undefined) return undefined;
  const m = /^(?:W\/)?"(\d+)"$/.exec(String(header).trim());
  if (!m) throw new HttpError(400, 'invalid_if_match', 'If-Match deve ser o ETag do produto, por exemplo "3".');
  return Number(m[1]);
}

function boolParam(query, name) {
  const raw = query.get(name);
  if (raw === null || raw === '') return undefined;
  if (raw === 'true' || raw === '1') return true;
  if (raw === 'false' || raw === '0') return false;
  throw new HttpError(400, 'invalid_parameter', `"${name}" deve ser true ou false.`, { parameter: name });
}

function centsParam(query, name) {
  const raw = query.get(name);
  if (raw === null || raw === '') return undefined;
  if (!/^\d{1,11}$/.test(raw)) throw new HttpError(400, 'invalid_parameter', `"${name}" é em centavos (inteiro), por exemplo 1990 para R$ 19,90.`, { parameter: name });
  return Number(raw);
}

/** Filtros comuns de lista, exportação e reajuste. */
export function readFilters(query) {
  const q = (query.get('q') ?? '').trim();
  if (q.length > 100) throw new HttpError(400, 'invalid_parameter', '"q" pode ter no máximo 100 caracteres.', { parameter: 'q' });
  const category = query.get('category');
  const brand = (query.get('brand') ?? '').trim();
  const tag = (query.get('tag') ?? '').trim();
  return {
    q: q || undefined,
    category: category === null || category === '' ? undefined : category === 'none' ? 0 : parseId(category, 'category'),
    brand: brand || undefined,
    tag: tag || undefined,
    active: boolParam(query, 'active'),
    onSale: boolParam(query, 'onSale') || undefined,
    minPrice: centsParam(query, 'minPrice'),
    maxPrice: centsParam(query, 'maxPrice'),
  };
}

/** Filtros vindos no corpo (reajuste): mesmos nomes da lista. */
function bodyFilters(filter = {}) {
  const query = new URLSearchParams();
  for (const [k, v] of Object.entries(filter ?? {})) if (v !== undefined && v !== null) query.set(k, String(v));
  return readFilters(query);
}

export function createCatalogServer({ catalog, apiKey = '', staticDir = null, corsOrigins = [], rateLimit, trustProxy = false, now }) {
  const expected = apiKey ? digest(apiKey) : null;
  const write = (handler) => async (ctx) => {
    if (expected) {
      const h = ctx.req.headers;
      const given = h['x-api-key'] ?? /^Bearer\s+(.+)$/i.exec(String(h.authorization ?? ''))?.[1];
      if (!given) throw new HttpError(401, 'missing_key', 'Alterar o catálogo exige a chave (cabeçalho X-Api-Key).');
      if (!timingSafeEqual(digest(given), expected)) throw new HttpError(401, 'invalid_key', 'Chave inválida.');
    }
    return handler(ctx);
  };
  const etag = (product) => ({ ETag: `"${product.version}"` });

  const router = createRouter()
    .get('/api/health', ({ res }) => sendJson(res, 200, { status: 'ok', writeProtected: Boolean(apiKey), ...catalog.stats() }))
    .get('/api/openapi.json', ({ res }) => sendJson(res, 200, openApiSpec, { 'Cache-Control': 'public, max-age=3600' }))

    // ------------------------------------------------------------ categorias
    .get('/api/categories', ({ res }) => sendJson(res, 200, { items: catalog.categoryTree() }))
    .post(
      '/api/categories',
      write(async ({ req, res }) => {
        const c = catalog.createCategory(await readJson(req));
        sendJson(res, 201, c, { Location: `/api/categories/${c.id}` });
      }),
    )
    .patch(
      '/api/categories/:id',
      write(async ({ req, res, params }) => sendJson(res, 200, catalog.updateCategory(parseId(params.id), await readJson(req)))),
    )
    .delete(
      '/api/categories/:id',
      write(({ res, params, query }) => {
        const raw = query.get('moveTo');
        const moveTo = raw === null ? undefined : raw === '0' ? 0 : parseId(raw, 'moveTo');
        sendJson(res, 200, catalog.deleteCategory(parseId(params.id), { moveTo }));
      }),
    )

    // ------------------------------------------------------------ produtos
    .get('/api/products', ({ res, query }) => {
      const sort = query.get('sort') || 'name';
      if (!Object.hasOwn(SORTS, sort)) throw new HttpError(400, 'invalid_parameter', `"sort" deve ser um de: ${Object.keys(SORTS).join(', ')}.`, { parameter: 'sort' });
      const result = catalog.listProducts({ ...readFilters(query), sort, page: intParam(query, 'page', { min: 1, max: 10_000, fallback: 1 }), pageSize: intParam(query, 'pageSize', { min: 1, max: 100, fallback: 24 }) });
      sendJson(res, 200, result, { 'X-Total-Count': String(result.total) });
    })
    .post(
      '/api/products',
      write(async ({ req, res }) => {
        const p = catalog.createProduct(await readJson(req, { limit: 64 * 1024 }));
        sendJson(res, 201, p, { Location: `/api/products/${p.id}`, ...etag(p) });
      }),
    )
    .post(
      '/api/products/bulk-price',
      write(async ({ req, res }) => {
        const body = await readJson(req);
        const unknown = Object.keys(body ?? {}).filter((k) => !['filter', 'percent', 'ending', 'dryRun'].includes(k));
        if (unknown.length) throw new HttpError(422, 'validation_failed', 'Confira os campos destacados.', { body: `Campos desconhecidos: ${unknown.join(', ')}.` });
        sendJson(res, 200, catalog.bulkPrice({ filter: bodyFilters(body.filter), percent: body.percent, ending: body.ending ?? null, dryRun: body.dryRun === true }));
      }),
    )
    .get('/api/products/sku/:sku', ({ res, params }) => {
      const p = catalog.getBySku(normalizeSku(decodeURIComponent(params.sku)));
      sendJson(res, 200, p, etag(p));
    })
    .get('/api/products/:id', ({ req, res, params }) => {
      const p = catalog.getProduct(parseId(params.id));
      if (req.headers['if-none-match'] === `"${p.version}"`) return sendJson(res, 304, undefined, etag(p));
      return sendJson(res, 200, p, etag(p));
    })
    .patch(
      '/api/products/:id',
      write(async ({ req, res, params }) => {
        const p = catalog.updateProduct(parseId(params.id), await readJson(req, { limit: 64 * 1024 }), { expectedVersion: parseIfMatch(req.headers['if-match']) });
        sendJson(res, 200, p, etag(p));
      }),
    )
    .delete(
      '/api/products/:id',
      write(({ res, params }) => {
        catalog.deleteProduct(parseId(params.id));
        res.writeHead(204).end();
      }),
    )
    .get('/api/products/:id/price-history', ({ res, params }) => sendJson(res, 200, { items: catalog.priceHistory(parseId(params.id)) }))

    // ------------------------------------------------------------ planilha
    .get('/api/export.csv', ({ res, query }) => {
      const day = new Date().toISOString().slice(0, 10);
      sendText(res, 200, productsToCsv(catalog.allProducts(readFilters(query))), 'text/csv; charset=utf-8', { 'Content-Disposition': `attachment; filename="produtos-${day}.csv"`, 'Cache-Control': 'no-store' });
    })
    .post(
      '/api/import',
      write(async ({ req, res, query }) => {
        const type = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
        if (!['text/csv', 'application/octet-stream'].includes(type)) throw new HttpError(415, 'unsupported_media_type', 'Envie a planilha com Content-Type text/csv.');
        const text = await readText(req, { limit: 4 * 1024 * 1024 });
        if (!text.trim()) throw new HttpError(400, 'empty_file', 'O arquivo está vazio.');
        const { rows, errors } = parseProductsCsv(text);
        if (!rows.length) throw new HttpError(422, 'nothing_to_import', errors[0]?.message ?? 'Nenhuma linha de produto encontrada.');
        if (rows.length > 5000) throw new HttpError(413, 'too_many_rows', 'No máximo 5.000 produtos por importação.');
        const dryRun = query.get('dryRun') === 'true';
        const report = catalog.importRows(rows, { dryRun });
        report.invalid.push(...errors.map((e) => ({ line: e.line, sku: '', message: e.message })));
        report.invalid.sort((a, b) => a.line - b.line);
        sendJson(res, dryRun ? 200 : 201, report);
      }),
    )
    .get('/api/stats', ({ res }) => sendJson(res, 200, catalog.stats()));

  return createHttpServer({ router, staticDir, corsOrigins, rateLimit, trustProxy, now: now ? () => now().getTime() : undefined });
}
