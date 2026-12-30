/**
 * Inicia a Gôndola. Variáveis (veja .env.example): PORT, HOST, DATABASE_FILE, API_KEY,
 * CORS_ORIGINS, RATE_LIMIT, TRUST_PROXY.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// O módulo node:sqlite ainda é marcado como experimental no Node 22: esconde só esse aviso.
const emitWarning = process.emitWarning;
process.emitWarning = (warning, ...args) => (String(warning).includes('SQLite') ? undefined : emitWarning.call(process, warning, ...args));

const { loadEnvFile } = await import('./http.js');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
await loadEnvFile(resolve(root, '.env'));

const { createCatalog } = await import('./catalog.js');
const { createCatalogServer } = await import('./app.js');

const env = process.env;
const port = Number(env.PORT || 3012);
const host = env.HOST || '127.0.0.1';
const apiKey = (env.API_KEY ?? '').trim();
if (apiKey && apiKey.length < 16) {
  console.error('API_KEY precisa ter pelo menos 16 caracteres. Gere uma com: node -e "console.log(crypto.randomBytes(24).toString(\'base64url\'))"');
  process.exit(1);
}

const catalog = createCatalog(resolve(root, env.DATABASE_FILE || 'data/catalog.db'));
const dist = resolve(root, 'dist');
const server = createCatalogServer({
  catalog,
  apiKey,
  staticDir: env.SERVE_STATIC !== 'false' && existsSync(dist) ? dist : null,
  // Leitura pública: outras aplicações (como o controle de estoque) podem consultar pelo navegador.
  corsOrigins: (env.CORS_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  trustProxy: env.TRUST_PROXY === 'true',
  rateLimit: { limit: Number(env.RATE_LIMIT || 240), windowMs: 60_000 },
});

// exposto na rede sem chave, não sobe: avisar no console não basta
if (!['127.0.0.1', 'localhost', '::1'].includes(host) && !apiKey) {
  console.error('HOST não é local: defina API_KEY (16+ caracteres). Sem ela, qualquer um na rede pode alterar o catálogo.');
  process.exit(1);
}
server.listen(port, host, () => {
  const { products, categories } = catalog.stats();
  console.log(`Gôndola em http://${host === '0.0.0.0' ? 'localhost' : host}:${port} — ${products} produtos, ${categories} categorias`);
  if (!apiKey) console.log('API_KEY não definida: qualquer um na rede pode alterar o catálogo. Defina antes de expor o servidor.');
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () =>
    server.close(() => {
      catalog.close();
      process.exit(0);
    }),
  );
}
