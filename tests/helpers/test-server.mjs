/**
 * Sobe a Gôndola real (SQLite em memória) para os testes de interface. Processo separado
 * porque o jsdom não carrega node:sqlite. Exige a chave TEST_API_KEY para gravar, assim o
 * teste passa também pelo diálogo da chave.
 */
process.emitWarning = () => {};
const { createCatalog } = await import('../../server/catalog.js');
const { createCatalogServer } = await import('../../server/app.js');

const catalog = createCatalog(':memory:');
const bebidas = catalog.createCategory({ name: 'Bebidas' });
const sucos = catalog.createCategory({ name: 'Sucos', parentId: bebidas.id });
const mercearia = catalog.createCategory({ name: 'Mercearia' });
catalog.createProduct({ sku: 'SUC-UVA-1L', name: 'Suco de uva integral 1 L', brand: 'Vale Verde', price: '12,90', cost: '7,50', categoryId: sucos.id, tags: ['integral'] });
catalog.createProduct({ sku: 'SUC-LAR-1L', name: 'Suco de laranja 1 L', brand: 'Vale Verde', price: '8,49', compareAtPrice: '9,99', categoryId: sucos.id });
catalog.createProduct({ sku: 'AGU-500', name: 'Água mineral 500 ml', brand: 'Fonte Clara', price: '2,29', categoryId: bebidas.id });
catalog.createProduct({ sku: 'CAF-500', name: 'Café torrado 500 g', brand: 'Serra Alta', price: '17,90', cost: '11,20', categoryId: mercearia.id, barcode: '7891000100103' });

const server = createCatalogServer({ catalog, apiKey: process.env.TEST_API_KEY ?? '', rateLimit: { limit: 10_000, windowMs: 60_000 } });
server.listen(0, '127.0.0.1', () => console.log(`PORT=${server.address().port}`));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
