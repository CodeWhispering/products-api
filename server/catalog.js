/**
 * Catálogo em SQLite (node:sqlite): categorias em árvore, produtos e histórico de preços.
 *
 * - Preços em centavos (inteiros).
 * - Cada produto tem "version": alterações com If-Match/expectedVersion não sobrescrevem
 *   a edição de outra pessoa (412 com o produto atual).
 * - Filtrar por uma categoria inclui as subcategorias (consulta recursiva).
 * - Toda mudança de preço vai para o histórico, com o motivo (cadastro, edição, reajuste, importação).
 */
import { openDatabase, transaction } from './db.js';
import { HttpError } from './http.js';
import { adjustPrice } from './shared/money.js';
import { ValidationError, validateCategory, validateProduct } from './shared/product.js';
import { fold, slugify } from './shared/text.js';

export const SORTS = { name: 'p.slug, p.id', price_asc: 'p.price, p.id', price_desc: 'p.price DESC, p.id', newest: 'p.created_at DESC, p.id DESC', sku: 'p.sku' };
export const MAX_DEPTH = 4;
export const MAX_BULK = 5000;

const MIGRATIONS = [
  `CREATE TABLE categories (
     id INTEGER PRIMARY KEY,
     name TEXT NOT NULL,
     slug TEXT NOT NULL,
     parent_id INTEGER REFERENCES categories (id) ON DELETE RESTRICT,
     description TEXT NOT NULL DEFAULT '',
     position INTEGER NOT NULL DEFAULT 0,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL
   );
   CREATE UNIQUE INDEX categories_sibling ON categories (COALESCE(parent_id, 0), slug);
   CREATE TABLE products (
     id INTEGER PRIMARY KEY,
     sku TEXT NOT NULL UNIQUE,
     name TEXT NOT NULL,
     slug TEXT NOT NULL UNIQUE,
     description TEXT NOT NULL DEFAULT '',
     category_id INTEGER REFERENCES categories (id) ON DELETE RESTRICT,
     brand TEXT NOT NULL DEFAULT '',
     price INTEGER NOT NULL CHECK (price >= 0),
     compare_at_price INTEGER,
     cost INTEGER,
     unit TEXT NOT NULL DEFAULT 'un',
     barcode TEXT UNIQUE,
     weight_grams INTEGER,
     active INTEGER NOT NULL DEFAULT 1,
     tags TEXT NOT NULL DEFAULT '[]',
     attributes TEXT NOT NULL DEFAULT '{}',
     search TEXT NOT NULL DEFAULT '',
     version INTEGER NOT NULL DEFAULT 1,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL
   );
   CREATE INDEX products_category ON products (category_id);
   CREATE INDEX products_price ON products (price);
   CREATE TABLE price_history (
     id INTEGER PRIMARY KEY,
     product_id INTEGER NOT NULL REFERENCES products (id) ON DELETE CASCADE,
     price INTEGER NOT NULL,
     compare_at_price INTEGER,
     cost INTEGER,
     reason TEXT NOT NULL,
     created_at TEXT NOT NULL
   );
   CREATE INDEX price_history_product ON price_history (product_id, id);`,
];

const fieldsError = (error) => (error instanceof ValidationError ? new HttpError(422, 'validation_failed', error.message, error.fields) : error);
const likeEscape = (s) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/**
 * @param {string} file banco ou ":memory:"
 * @param {{ now?: () => Date }} [options]
 */
export function createCatalog(file, { now = () => new Date() } = {}) {
  const db = openDatabase(file, MIGRATIONS);
  const iso = () => now().toISOString();
  const run = (fn) => transaction(db, fn);

  // ------------------------------------------------------------ categorias

  const categoryRow = (id) => db.prepare('SELECT * FROM categories WHERE id = ?').get(id);
  const requireCategory = (id, field = 'categoryId') => {
    const row = categoryRow(id);
    if (!row) throw new HttpError(422, 'validation_failed', 'Confira os campos destacados.', { [field]: `Categoria ${id} não existe.` });
    return row;
  };

  /** Ids da categoria e de todas as descendentes. */
  function descendantIds(id) {
    return db
      .prepare('WITH RECURSIVE tree(id) AS (SELECT ? UNION ALL SELECT c.id FROM categories c JOIN tree t ON c.parent_id = t.id) SELECT id FROM tree')
      .all(id)
      .map((r) => r.id);
  }

  /** Caminho "Bebidas › Refrigerantes" e a profundidade (1 = raiz). */
  function pathOf(id) {
    const names = [];
    let row = categoryRow(id);
    while (row) {
      names.unshift(row.name);
      row = row.parent_id ? categoryRow(row.parent_id) : null;
    }
    return names;
  }

  const subtreeHeight = (id) => {
    const children = db.prepare('SELECT id FROM categories WHERE parent_id = ?').all(id);
    return 1 + Math.max(0, ...children.map((c) => subtreeHeight(c.id)));
  };

  function assertSiblingFree(parentId, slug, exceptId = 0) {
    const clash = db.prepare('SELECT name FROM categories WHERE COALESCE(parent_id, 0) = ? AND slug = ? AND id <> ?').get(parentId ?? 0, slug, exceptId);
    if (clash) throw new HttpError(409, 'category_exists', `Já existe a categoria "${clash.name}" neste nível.`, { name: 'Já existe uma categoria com esse nome neste nível.' });
  }

  /** Lista em ordem de árvore, com caminho, nível e contagens (diretas e com as subcategorias). */
  function categoryTree() {
    const rows = db.prepare('SELECT c.*, (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id) AS direct FROM categories c ORDER BY c.position, c.slug').all();
    const byParent = new Map();
    for (const r of rows) byParent.set(r.parent_id ?? 0, [...(byParent.get(r.parent_id ?? 0) ?? []), r]);
    const out = [];
    const walk = (parentId, depth, path) => {
      for (const r of byParent.get(parentId) ?? []) {
        const node = { id: r.id, name: r.name, slug: r.slug, parentId: r.parent_id, description: r.description, position: r.position, depth, path: [...path, r.name], productCount: r.direct, totalCount: 0 };
        out.push(node);
        const before = out.length;
        walk(r.id, depth + 1, node.path);
        node.totalCount = node.productCount + out.slice(before).filter((n) => n.depth === depth + 1).reduce((sum, n) => sum + n.totalCount, 0);
      }
    };
    walk(0, 1, []);
    return out;
  }

  // ------------------------------------------------------------ produtos

  function present(row) {
    return {
      id: row.id,
      sku: row.sku,
      name: row.name,
      slug: row.slug,
      description: row.description,
      categoryId: row.category_id,
      categoryPath: row.category_id ? pathOf(row.category_id) : [],
      brand: row.brand,
      price: row.price,
      compareAtPrice: row.compare_at_price,
      cost: row.cost,
      onSale: row.compare_at_price !== null && row.compare_at_price > row.price,
      unit: row.unit,
      barcode: row.barcode,
      weightGrams: row.weight_grams,
      active: row.active === 1,
      tags: JSON.parse(row.tags),
      attributes: JSON.parse(row.attributes),
      version: row.version,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  const productRow = (id) => db.prepare('SELECT * FROM products WHERE id = ?').get(id);
  const requireProduct = (id) => {
    const row = productRow(id);
    if (!row) throw new HttpError(404, 'not_found', 'Produto não encontrado.');
    return row;
  };

  function uniqueSlug(name, exceptId = 0) {
    const base = slugify(name) || 'produto';
    let slug = base;
    for (let i = 2; db.prepare('SELECT 1 FROM products WHERE slug = ? AND id <> ?').get(slug, exceptId); i += 1) slug = `${base}-${i}`;
    return slug;
  }

  function assertUnique(p, exceptId = 0) {
    const sku = db.prepare('SELECT name FROM products WHERE sku = ? AND id <> ?').get(p.sku, exceptId);
    if (sku) throw new HttpError(409, 'sku_taken', `O SKU ${p.sku} já é do produto "${sku.name}".`, { sku: 'SKU já usado por outro produto.' });
    if (p.barcode) {
      const bar = db.prepare('SELECT name FROM products WHERE barcode = ? AND id <> ?').get(p.barcode, exceptId);
      if (bar) throw new HttpError(409, 'barcode_taken', `O código de barras ${p.barcode} já é do produto "${bar.name}".`, { barcode: 'Código de barras já usado por outro produto.' });
    }
  }

  const searchText = (p) => fold([p.name, p.sku, p.brand, p.barcode ?? '', ...(p.tags ?? [])].join(' '));

  function recordPrice(productId, p, reason) {
    db.prepare('INSERT INTO price_history (product_id, price, compare_at_price, cost, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(productId, p.price, p.compareAtPrice, p.cost, reason, iso());
  }

  function insertProduct(input, reason = 'create') {
    let p;
    try {
      p = validateProduct(input);
    } catch (error) {
      throw fieldsError(error);
    }
    if (p.categoryId) requireCategory(p.categoryId);
    assertUnique(p);
    const at = iso();
    const { lastInsertRowid } = db
      .prepare(
        `INSERT INTO products (sku, name, slug, description, category_id, brand, price, compare_at_price, cost, unit, barcode, weight_grams, active, tags, attributes, search, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(p.sku, p.name, uniqueSlug(p.name), p.description, p.categoryId, p.brand, p.price, p.compareAtPrice, p.cost, p.unit, p.barcode, p.weightGrams, p.active ? 1 : 0, JSON.stringify(p.tags), JSON.stringify(p.attributes), searchText(p), at, at);
    const id = Number(lastInsertRowid);
    recordPrice(id, p, reason);
    return id;
  }

  function applyUpdate(row, patch, reason = 'edit') {
    const current = present(row);
    const next = { ...current, ...patch };
    if (patch.categoryId) requireCategory(patch.categoryId);
    assertUnique(next, row.id);
    db.prepare(
      `UPDATE products SET sku = ?, name = ?, slug = ?, description = ?, category_id = ?, brand = ?, price = ?, compare_at_price = ?, cost = ?, unit = ?, barcode = ?, weight_grams = ?, active = ?,
       tags = ?, attributes = ?, search = ?, version = version + 1, updated_at = ? WHERE id = ?`,
    ).run(
      next.sku,
      next.name,
      patch.name && patch.name !== current.name ? uniqueSlug(next.name, row.id) : current.slug,
      next.description,
      next.categoryId,
      next.brand,
      next.price,
      next.compareAtPrice,
      next.cost,
      next.unit,
      next.barcode,
      next.weightGrams,
      next.active ? 1 : 0,
      JSON.stringify(next.tags),
      JSON.stringify(next.attributes),
      searchText(next),
      iso(),
      row.id,
    );
    if (next.price !== current.price || next.compareAtPrice !== current.compareAtPrice || next.cost !== current.cost) recordPrice(row.id, next, reason);
  }

  /** WHERE dos filtros de lista (sem o de marca quando for para a faceta de marcas). */
  function where(f, { skipBrand = false } = {}) {
    const w = [];
    const a = [];
    if (f.q) {
      for (const word of fold(f.q).split(' ').filter(Boolean).slice(0, 8)) {
        w.push("p.search LIKE ? ESCAPE '\\'");
        a.push(`%${likeEscape(word)}%`);
      }
    }
    if (f.category !== undefined) {
      if (f.category === 0) w.push('p.category_id IS NULL');
      else {
        const ids = descendantIds(f.category);
        w.push(`p.category_id IN (${ids.map(() => '?').join(',')})`);
        a.push(...ids);
      }
    }
    if (f.brand && !skipBrand) {
      w.push('lower(p.brand) = lower(?)');
      a.push(f.brand);
    }
    if (f.active !== undefined) {
      w.push('p.active = ?');
      a.push(f.active ? 1 : 0);
    }
    if (f.minPrice !== undefined) {
      w.push('p.price >= ?');
      a.push(f.minPrice);
    }
    if (f.maxPrice !== undefined) {
      w.push('p.price <= ?');
      a.push(f.maxPrice);
    }
    if (f.onSale) w.push('p.compare_at_price > p.price');
    if (f.tag) {
      w.push('EXISTS (SELECT 1 FROM json_each(p.tags) WHERE value = ?)');
      a.push(f.tag);
    }
    return { sql: w.length ? `WHERE ${w.join(' AND ')}` : '', args: a };
  }

  const catalog = {
    db,

    // -------------------------------------------------------------- categorias

    categoryTree,

    createCategory(input) {
      let c;
      try {
        c = validateCategory(input);
      } catch (error) {
        throw fieldsError(error);
      }
      if (c.parentId) {
        requireCategory(c.parentId, 'parentId');
        if (pathOf(c.parentId).length >= MAX_DEPTH) throw new HttpError(422, 'validation_failed', 'Confira os campos destacados.', { parentId: `No máximo ${MAX_DEPTH} níveis de categoria.` });
      }
      const slug = slugify(c.name);
      assertSiblingFree(c.parentId, slug);
      const position = c.position ?? db.prepare('SELECT COALESCE(MAX(position) + 1, 0) AS n FROM categories WHERE COALESCE(parent_id, 0) = ?').get(c.parentId ?? 0).n;
      const { lastInsertRowid } = db.prepare('INSERT INTO categories (name, slug, parent_id, description, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(c.name, slug, c.parentId, c.description, position, iso(), iso());
      return categoryTree().find((n) => n.id === Number(lastInsertRowid));
    },

    updateCategory(id, input) {
      const row = categoryRow(id);
      if (!row) throw new HttpError(404, 'not_found', 'Categoria não encontrada.');
      let c;
      try {
        c = validateCategory(input, { partial: true });
      } catch (error) {
        throw fieldsError(error);
      }
      const parentId = Object.hasOwn(c, 'parentId') ? c.parentId : row.parent_id;
      if (parentId) {
        requireCategory(parentId, 'parentId');
        if (descendantIds(id).includes(parentId)) throw new HttpError(422, 'validation_failed', 'Confira os campos destacados.', { parentId: 'Uma categoria não pode ficar dentro dela mesma ou de uma subcategoria sua.' });
        if (pathOf(parentId).length + subtreeHeight(id) > MAX_DEPTH) throw new HttpError(422, 'validation_failed', 'Confira os campos destacados.', { parentId: `Assim a árvore passaria de ${MAX_DEPTH} níveis.` });
      }
      const name = c.name ?? row.name;
      const slug = slugify(name);
      assertSiblingFree(parentId, slug, id);
      db.prepare('UPDATE categories SET name = ?, slug = ?, parent_id = ?, description = ?, position = ?, updated_at = ? WHERE id = ?').run(name, slug, parentId, c.description ?? row.description, c.position ?? row.position, iso(), id);
      return categoryTree().find((n) => n.id === id);
    },

    /**
     * Apaga a categoria. Com produtos ou subcategorias, exige moveTo:
     * outra categoria (que não seja descendente) ou 0 (raiz / sem categoria).
     */
    deleteCategory(id, { moveTo } = {}) {
      if (!categoryRow(id)) throw new HttpError(404, 'not_found', 'Categoria não encontrada.');
      const children = db.prepare('SELECT COUNT(*) AS n FROM categories WHERE parent_id = ?').get(id).n;
      const products = db.prepare('SELECT COUNT(*) AS n FROM products WHERE category_id = ?').get(id).n;
      if ((children || products) && moveTo === undefined) {
        throw new HttpError(409, 'category_not_empty', `A categoria tem ${products} produto(s) e ${children} subcategoria(s). Escolha para onde movê-los.`, { products, children });
      }
      if (moveTo) {
        requireCategory(moveTo, 'moveTo');
        if (descendantIds(id).includes(moveTo)) throw new HttpError(422, 'validation_failed', 'Confira os campos destacados.', { moveTo: 'Escolha uma categoria fora da que será apagada.' });
      }
      return run(() => {
        const target = moveTo || null;
        for (const child of db.prepare('SELECT id, slug FROM categories WHERE parent_id = ?').all(id)) assertSiblingFree(target, child.slug, child.id);
        db.prepare('UPDATE categories SET parent_id = ? WHERE parent_id = ?').run(target, id);
        db.prepare('UPDATE products SET category_id = ?, version = version + 1, updated_at = ? WHERE category_id = ?').run(target, iso(), id);
        db.prepare('DELETE FROM categories WHERE id = ?').run(id);
        return { movedProducts: products, movedCategories: children };
      });
    },

    // -------------------------------------------------------------- produtos

    listProducts({ sort = 'name', page = 1, pageSize = 24, ...filters } = {}) {
      const f = where(filters);
      const total = db.prepare(`SELECT COUNT(*) AS n FROM products p ${f.sql}`).get(...f.args).n;
      const items = db
        .prepare(`SELECT p.* FROM products p ${f.sql} ORDER BY ${SORTS[sort]} LIMIT ? OFFSET ?`)
        .all(...f.args, pageSize, (page - 1) * pageSize)
        .map(present);
      const fb = where(filters, { skipBrand: true });
      const brands = db.prepare(`SELECT p.brand AS name, COUNT(*) AS count FROM products p ${fb.sql ? `${fb.sql} AND` : 'WHERE'} p.brand <> '' GROUP BY lower(p.brand) ORDER BY count DESC, p.brand LIMIT 20`).all(...fb.args);
      const range = db.prepare(`SELECT MIN(p.price) AS min, MAX(p.price) AS max FROM products p ${f.sql}`).get(...f.args);
      const tags = db.prepare(`SELECT j.value AS name, COUNT(*) AS count FROM products p, json_each(p.tags) j ${f.sql} GROUP BY j.value ORDER BY count DESC, j.value LIMIT 20`).all(...f.args);
      return { items, total, page, pageSize, pages: Math.max(1, Math.ceil(total / pageSize)), facets: { brands, tags, price: range.min === null ? null : range } };
    },

    getProduct(id) {
      return present(requireProduct(id));
    },

    getBySku(sku) {
      const row = db.prepare('SELECT * FROM products WHERE sku = ?').get(String(sku).toUpperCase());
      if (!row) throw new HttpError(404, 'not_found', `Nenhum produto com o SKU ${sku}.`);
      return present(row);
    },

    createProduct(input) {
      return run(() => present(productRow(insertProduct(input))));
    },

    updateProduct(id, input, { expectedVersion } = {}) {
      return run(() => {
        const row = requireProduct(id);
        if (expectedVersion !== undefined && expectedVersion !== row.version) {
          throw new HttpError(412, 'version_conflict', 'Este produto foi alterado por outra pessoa enquanto você editava. Confira os dados atuais.', { current: present(row) });
        }
        let patch;
        try {
          patch = validateProduct(input, { partial: true, current: present(row) });
        } catch (error) {
          throw fieldsError(error);
        }
        applyUpdate(row, patch);
        return present(productRow(id));
      });
    },

    deleteProduct(id) {
      requireProduct(id);
      db.prepare('DELETE FROM products WHERE id = ?').run(id);
    },

    priceHistory(id) {
      requireProduct(id);
      return db
        .prepare('SELECT price, compare_at_price, cost, reason, created_at FROM price_history WHERE product_id = ? ORDER BY id')
        .all(id)
        .map((h) => ({ price: h.price, compareAtPrice: h.compare_at_price, cost: h.cost, reason: h.reason, at: h.created_at }));
    },

    /**
     * Reajuste em lote: percentual (de -90 a +500) e, opcionalmente, preço terminando em ,90/,99…
     * O preço "de" (promoção) acompanha o reajuste. dryRun mostra o antes e depois sem gravar.
     */
    bulkPrice({ filter = {}, percent, ending = null, dryRun = false }) {
      const errors = {};
      if (typeof percent !== 'number' || !Number.isFinite(percent) || percent < -90 || percent > 500) errors.percent = 'Use um percentual entre -90 e 500.';
      if (ending !== null && (!Number.isInteger(ending) || ending < 0 || ending > 99)) errors.ending = 'Use centavos de 0 a 99, como 90 ou 99.';
      if (Object.keys(errors).length) throw new HttpError(422, 'validation_failed', 'Confira os campos destacados.', errors);
      const f = where(filter);
      const rows = db.prepare(`SELECT p.* FROM products p ${f.sql} ORDER BY p.slug, p.id LIMIT ?`).all(...f.args, MAX_BULK + 1);
      if (rows.length > MAX_BULK) throw new HttpError(413, 'too_many_products', `O filtro pega mais de ${MAX_BULK} produtos. Restrinja por categoria ou marca.`);
      const changes = rows
        .map((r) => {
          const price = adjustPrice(r.price, percent, ending);
          let compareAt = r.compare_at_price === null ? null : adjustPrice(r.compare_at_price, percent, ending);
          if (compareAt !== null && compareAt <= price) compareAt = null; // a promoção deixa de fazer sentido
          return { id: r.id, sku: r.sku, name: r.name, from: r.price, to: price, compareAtFrom: r.compare_at_price, compareAtTo: compareAt, row: r };
        })
        .filter((c) => c.from !== c.to || c.compareAtFrom !== c.compareAtTo);
      const summary = { dryRun, matched: rows.length, changed: changes.length, items: changes.slice(0, 200).map(({ row, ...c }) => c) };
      if (dryRun) return summary;
      run(() => {
        for (const c of changes) applyUpdate(c.row, { price: c.to, compareAtPrice: c.compareAtTo }, 'bulk');
      });
      return summary;
    },

    /** Para exportar: todos os produtos do filtro, na ordem do nome. */
    allProducts(filter = {}) {
      const f = where(filter);
      return db.prepare(`SELECT p.* FROM products p ${f.sql} ORDER BY p.slug, p.id`).all(...f.args).map(present);
    },

    /** Categoria pelo caminho "Bebidas > Refrigerantes" (cria o que faltar). */
    ensureCategoryPath(names) {
      let parentId = null;
      for (const raw of names.slice(0, MAX_DEPTH)) {
        const name = raw.trim();
        if (!name) continue;
        const slug = slugify(name);
        if (!slug) continue;
        const found = db.prepare('SELECT id FROM categories WHERE COALESCE(parent_id, 0) = ? AND slug = ?').get(parentId ?? 0, slug);
        parentId = found ? found.id : catalog.createCategory({ name: name.slice(0, 60), parentId }).id;
      }
      return parentId;
    },

    /**
     * Importa linhas já lidas do CSV: atualiza pelo SKU ou cria. Cada linha é validada sozinha.
     * @param {{ line: number, product: object, categoryPath: string[] }[]} rows
     */
    importRows(rows, { dryRun = false } = {}) {
      const report = { dryRun, total: rows.length, created: 0, updated: 0, unchanged: 0, invalid: [], categoriesCreated: [] };
      const before = new Set(db.prepare('SELECT id FROM categories').all().map((r) => r.id));
      const work = () => {
        for (const { line, product, categoryPath } of rows) {
          try {
            run(() => {
              const input = { ...product };
              if (categoryPath.length) input.categoryId = catalog.ensureCategoryPath(categoryPath);
              const existing = db.prepare('SELECT * FROM products WHERE sku = ?').get(String(input.sku ?? '').trim().toUpperCase());
              if (!existing) {
                insertProduct(input, 'import');
                report.created += 1;
                return;
              }
              let patch;
              try {
                patch = validateProduct(input, { partial: true, current: present(existing) });
              } catch (error) {
                throw fieldsError(error);
              }
              const cur = present(existing);
              const same = Object.entries(patch).every(([k, v]) => JSON.stringify(v) === JSON.stringify(cur[k]));
              if (same) report.unchanged += 1;
              else {
                applyUpdate(existing, patch, 'import');
                report.updated += 1;
              }
            });
          } catch (error) {
            if (!(error instanceof HttpError)) throw error;
            report.invalid.push({ line, sku: String(product.sku ?? ''), message: error.details && typeof error.details === 'object' ? Object.values(error.details).filter((v) => typeof v === 'string').join(' ') || error.message : error.message });
          }
        }
        report.categoriesCreated = db
          .prepare('SELECT id FROM categories')
          .all()
          .filter((r) => !before.has(r.id))
          .map((r) => pathOf(r.id).join(' › '));
      };
      if (!dryRun) {
        work();
        return report;
      }
      // Prévia: faz tudo numa transação e desfaz no fim (cada linha vira um savepoint dentro dela).
      const undo = Symbol('desfazer');
      try {
        run(() => {
          work();
          throw undo;
        });
      } catch (error) {
        if (error !== undo) throw error;
      }
      return report;
    },

    stats() {
      return db
        .prepare(
          `SELECT COUNT(*) AS products, COALESCE(SUM(active), 0) AS active, COALESCE(SUM(compare_at_price > price), 0) AS onSale,
                  (SELECT COUNT(*) FROM categories) AS categories, COALESCE(SUM(category_id IS NULL), 0) AS uncategorized FROM products`,
        )
        .get();
    },

    close() {
      db.close();
    },
  };
  return catalog;
}
