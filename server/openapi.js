/** Descrição OpenAPI 3.1 (servida em /api/openapi.json). */
const json = (schema) => ({ 'application/json': { schema } });
const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const error = (description) => ({ description, content: json(ref('Error')) });
const str = (extra = {}) => ({ type: 'string', ...extra });
const int = (extra = {}) => ({ type: 'integer', ...extra });
const key = { security: [{ apiKey: [] }] };
const id = { name: 'id', in: 'path', required: true, schema: int() };
const money = (description) => ({ oneOf: [int({ minimum: 0 }), str({ example: '19,90' })], description: `${description} (centavos inteiros, ou texto "19,90")` });
const filters = [
  { name: 'q', in: 'query', schema: str({ maxLength: 100 }), description: 'Nome, SKU, marca, código de barras ou etiqueta (sem acento)' },
  { name: 'category', in: 'query', schema: str(), description: 'Id da categoria (inclui as subcategorias) ou "none"' },
  { name: 'brand', in: 'query', schema: str() },
  { name: 'tag', in: 'query', schema: str() },
  { name: 'active', in: 'query', schema: { type: 'boolean' } },
  { name: 'onSale', in: 'query', schema: { type: 'boolean' } },
  { name: 'minPrice', in: 'query', schema: int(), description: 'Centavos' },
  { name: 'maxPrice', in: 'query', schema: int(), description: 'Centavos' },
];

const productInput = {
  type: 'object',
  additionalProperties: false,
  properties: {
    sku: str({ pattern: '^[A-Z0-9][A-Z0-9._-]{1,31}$' }),
    name: str({ maxLength: 120 }),
    description: str({ maxLength: 5000 }),
    categoryId: { type: ['integer', 'null'] },
    brand: str({ maxLength: 60 }),
    price: money('Preço de venda'),
    compareAtPrice: { ...money('Preço "de" riscado na promoção; maior que o preço'), nullable: true },
    cost: { ...money('Custo'), nullable: true },
    unit: str({ enum: ['un', 'kg', 'g', 'l', 'ml', 'm', 'cx', 'pct', 'par'] }),
    barcode: { type: ['string', 'null'], description: 'EAN-8, UPC-A, EAN-13 ou GTIN-14 com dígito verificador válido' },
    weightGrams: { type: ['integer', 'null'] },
    active: { type: 'boolean' },
    tags: { type: 'array', items: str(), maxItems: 15 },
    attributes: { type: 'object', additionalProperties: str({ maxLength: 100 }), description: 'Até 20 pares, como { "cor": "azul" }' },
  },
};

export const openApiSpec = {
  openapi: '3.1.0',
  info: {
    title: 'Gôndola — API de produtos e categorias',
    version: '1.0.0',
    description: 'Catálogo com categorias em árvore, SKU e código de barras únicos, preços em centavos com histórico, facetas de busca, reajuste em lote e planilha CSV. Leitura pública; escrita com X-Api-Key quando API_KEY está definida.',
    license: { name: 'MIT' },
  },
  servers: [{ url: '/' }],
  components: {
    securitySchemes: { apiKey: { type: 'apiKey', in: 'header', name: 'X-Api-Key' } },
    schemas: {
      ProductInput: productInput,
      Product: {
        allOf: [
          productInput,
          {
            type: 'object',
            properties: { id: int(), slug: str(), categoryPath: { type: 'array', items: str() }, onSale: { type: 'boolean' }, version: int(), createdAt: str({ format: 'date-time' }), updatedAt: str({ format: 'date-time' }) },
          },
        ],
      },
      Category: { type: 'object', properties: { id: int(), name: str(), slug: str(), parentId: { type: ['integer', 'null'] }, depth: int(), path: { type: 'array', items: str() }, productCount: int(), totalCount: int() } },
      Error: { type: 'object', properties: { error: { type: 'object', properties: { code: str(), message: str(), details: { type: ['object', 'null'] } } } } },
    },
  },
  paths: {
    '/api/health': { get: { summary: 'Situação e totais', responses: { 200: { description: 'OK' } } } },
    '/api/categories': {
      get: { summary: 'Árvore de categorias (em ordem, com caminho, nível e contagens)', responses: { 200: { description: '{ items: Category[] }' } } },
      post: { ...key, summary: 'Cria categoria (até 4 níveis)', requestBody: { required: true, content: json({ type: 'object', properties: { name: str(), parentId: { type: ['integer', 'null'] }, description: str() }, required: ['name'] }) }, responses: { 201: { description: 'Criada', content: json(ref('Category')) }, 409: error('Nome repetido no mesmo nível') } },
    },
    '/api/categories/{id}': {
      parameters: [id],
      patch: { ...key, summary: 'Renomeia ou move (sem ciclos, até 4 níveis)', responses: { 200: { description: 'OK' }, 422: error('Ciclo ou profundidade') } },
      delete: { ...key, summary: 'Apaga; com produtos/subcategorias exige ?moveTo=<id> ou 0', parameters: [{ name: 'moveTo', in: 'query', schema: int() }], responses: { 200: { description: '{ movedProducts, movedCategories }' }, 409: error('category_not_empty') } },
    },
    '/api/products': {
      get: {
        summary: 'Lista com busca, filtros, ordenação e facetas (marcas, etiquetas, faixa de preço)',
        parameters: [...filters, { name: 'sort', in: 'query', schema: str({ enum: ['name', 'price_asc', 'price_desc', 'newest', 'sku'] }) }, { name: 'page', in: 'query', schema: int() }, { name: 'pageSize', in: 'query', schema: int({ maximum: 100 }) }],
        responses: { 200: { description: '{ items, total, page, pages, facets }' } },
      },
      post: { ...key, summary: 'Cria produto', requestBody: { required: true, content: json(ref('ProductInput')) }, responses: { 201: { description: 'Criado (ETag)', content: json(ref('Product')) }, 409: error('sku_taken ou barcode_taken'), 422: error('Campos inválidos') } },
    },
    '/api/products/{id}': {
      parameters: [id],
      get: { summary: 'Produto (ETag; If-None-Match → 304)', responses: { 200: { description: 'OK', content: json(ref('Product')) }, 304: { description: 'Não mudou' }, 404: error('Não encontrado') } },
      patch: { ...key, summary: 'Altera só os campos enviados (If-Match opcional)', parameters: [{ name: 'If-Match', in: 'header', schema: str({ example: '"3"' }) }], requestBody: { required: true, content: json(ref('ProductInput')) }, responses: { 200: { description: 'OK' }, 412: error('version_conflict (details.current)') } },
      delete: { ...key, summary: 'Apaga', responses: { 204: { description: 'OK' } } },
    },
    '/api/products/sku/{sku}': { get: { summary: 'Produto pelo SKU (usado pela integração do estoque)', parameters: [{ name: 'sku', in: 'path', required: true, schema: str() }], responses: { 200: { description: 'OK' }, 404: error('Não encontrado') } } },
    '/api/products/{id}/price-history': { get: { summary: 'Histórico de preço, custo e preço "de"', parameters: [id], responses: { 200: { description: 'OK' } } } },
    '/api/products/bulk-price': {
      post: {
        ...key,
        summary: 'Reajuste em lote (percentual, final de centavos opcional); dryRun mostra antes e depois',
        requestBody: { required: true, content: json({ type: 'object', properties: { filter: { type: 'object', description: 'Mesmos filtros da lista' }, percent: { type: 'number', minimum: -90, maximum: 500 }, ending: { type: ['integer', 'null'], minimum: 0, maximum: 99 }, dryRun: { type: 'boolean' } }, required: ['percent'] }) },
        responses: { 200: { description: '{ matched, changed, items[{ sku, from, to }] }' }, 413: error('Mais de 5000 produtos') },
      },
    },
    '/api/export.csv': { get: { summary: 'Planilha (";" e BOM) com os filtros da lista', parameters: filters, responses: { 200: { description: 'text/csv' } } } },
    '/api/import': {
      post: {
        ...key,
        summary: 'Importa a planilha: atualiza pelo SKU ou cria; categorias pelo caminho "A > B"',
        parameters: [{ name: 'dryRun', in: 'query', schema: { type: 'boolean' } }],
        requestBody: { required: true, content: { 'text/csv': { schema: str() } } },
        responses: { 200: { description: 'Prévia' }, 201: { description: '{ created, updated, unchanged, invalid[], categoriesCreated[] }' } },
      },
    },
  },
};
