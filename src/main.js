import '@fontsource/barlow/400.css';
import '@fontsource/barlow/600.css';
import '@fontsource/barlow-condensed/600.css';
import '@fontsource/barlow-condensed/800.css';
import './style.css';

import { checkGtin } from '../server/shared/gtin.js';
import { MoneyError, formatDecimal, formatMoney, margin, parseMoney } from '../server/shared/money.js';
import { SKU, UNITS, normalizeSku } from '../server/shared/product.js';
import { ApiError, get, onKeyNeeded, request } from './lib/api.js';
import { readFileText } from './lib/files.js';

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const PAGE_SIZE = 24;
const REASON = { create: 'cadastro', edit: 'edição', bulk: 'reajuste em lote', import: 'planilha' };
const pct = (n) => `${n.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;

const state = { categories: [], filters: {}, sort: 'name', page: 1, data: null, selectedCategory: null, editing: null };

function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v === true) node.setAttribute(k, '');
    else node.setAttribute(k, v);
  }
  node.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}
const svg = (tag, attrs = {}) => {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
};

let toastTimer;
function toast(message) {
  const t = $('#toast');
  t.textContent = message;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 3600);
}
const fail = (error) => toast(error instanceof ApiError ? error.message : 'Algo deu errado. Tente de novo.');

// ------------------------------------------------------------------ diálogo único

function openDialog(...content) {
  const d = $('#dialog');
  d.replaceChildren(h('div', { class: 'dialog__body' }, ...content));
  if (!d.open) d.showModal();
  return d;
}
const closeDialog = () => $('#dialog').close();

// A chave tem o próprio diálogo, por cima de qualquer outro: pedir a chave no meio do reajuste
// ou da importação não pode apagar o que estava aberto.
onKeyNeeded(
  (reason) =>
    new Promise((resolve) => {
      const d = $('#key-dialog');
      const input = h('input', { type: 'password', id: 'key-input', autocomplete: 'off', 'aria-label': 'Chave' });
      let answer = null;
      const form = h(
        'form',
        { class: 'form', method: 'dialog' },
        h('h2', {}, 'Chave para alterar o catálogo'),
        h('p', { class: 'muted' }, 'Este servidor exige a chave API_KEY para gravar. Ela fica só nesta aba.'),
        input,
        h('p', { class: 'error', role: 'alert' }, reason),
        h('div', { class: 'dialog__actions' }, h('button', { type: 'button', class: 'btn', onclick: () => d.close() }, 'Cancelar'), h('button', { type: 'submit', class: 'btn btn--tag' }, 'Usar chave')),
      );
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        answer = input.value.trim() || null;
        d.close();
      });
      d.replaceChildren(h('div', { class: 'dialog__body' }, form));
      d.addEventListener('close', () => resolve(answer), { once: true });
      d.showModal();
      input.focus();
    }),
);

// ------------------------------------------------------------------ dados

function query(extra = {}) {
  const p = new URLSearchParams();
  const f = { ...state.filters, ...extra };
  for (const [k, v] of Object.entries(f)) if (v !== undefined && v !== null && v !== '' && v !== false) p.set(k, String(v));
  return p;
}

async function loadStats() {
  const s = await get('/api/health');
  $('#stats').replaceChildren(h('span', {}, h('b', {}, String(s.products)), ' produtos'), h('span', {}, h('b', {}, String(s.onSale)), ' em promoção'), h('span', {}, h('b', {}, String(s.categories)), ' categorias'), s.writeProtected ? h('span', { class: 'lock' }, 'escrita com chave') : '');
}

async function loadCategories() {
  state.categories = (await get('/api/categories')).items;
  renderTree();
}

let listTicket = 0;
async function loadProducts() {
  const ticket = ++listTicket;
  const p = query({ sort: state.sort, page: state.page, pageSize: PAGE_SIZE });
  const data = await get(`/api/products?${p}`);
  if (ticket !== listTicket) return;
  state.data = data;
  renderProducts();
  renderFacets();
  $('#export').href = `/api/export.csv?${query()}`;
}

const reload = () => Promise.all([loadStats(), loadCategories(), loadProducts()]).catch(fail);

// ------------------------------------------------------------------ categorias

function renderTree() {
  const cur = state.filters.category;
  const item = (label, value, count, depth = 1, id = null) =>
    h(
      'button',
      { type: 'button', class: `tree__item${String(cur ?? '') === String(value ?? '') ? ' is-active' : ''}`, style: `--depth:${depth}`, dataset: { category: value ?? '', id: id ?? '' }, 'aria-current': String(cur ?? '') === String(value ?? '') ? 'true' : null },
      h('span', {}, label),
      count === null ? '' : h('span', { class: 'tree__count' }, String(count)),
    );
  $('#tree').replaceChildren(item('Todos os produtos', null, null), ...state.categories.map((c) => item(c.name, c.id, c.totalCount, c.depth, c.id)), item('Sem categoria', 'none', null));
  const selected = state.categories.find((c) => c.id === cur);
  state.selectedCategory = selected ?? null;
  $('#cat-actions').hidden = !selected;
  $('#new-subcategory').hidden = selected?.depth >= 4;
}

$('#tree').addEventListener('click', (e) => {
  const b = e.target.closest('[data-category]');
  if (!b) return;
  const v = b.dataset.category;
  state.filters.category = v === '' ? undefined : v === 'none' ? 'none' : Number(v);
  state.page = 1;
  renderTree();
  loadProducts().catch(fail);
});

function categoryNameDialog({ title, value = '', submit }) {
  const input = h('input', { id: 'category-name', value, maxlength: '60', 'aria-label': 'Nome da categoria' });
  const error = h('p', { class: 'error', role: 'alert' });
  const form = h('form', { class: 'form' }, h('h2', {}, title), input, error, h('div', { class: 'dialog__actions' }, h('button', { type: 'button', class: 'btn', onclick: closeDialog }, 'Cancelar'), h('button', { type: 'submit', class: 'btn btn--tag' }, 'Salvar')));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await submit(input.value);
      closeDialog();
      await reload();
    } catch (err) {
      error.textContent = err instanceof ApiError ? Object.values(err.details ?? {})[0] ?? err.message : 'Algo deu errado.';
    }
  });
  openDialog(form);
  input.focus();
}

$('#new-category').addEventListener('click', () => categoryNameDialog({ title: 'Nova categoria', submit: (name) => request('/api/categories', { method: 'POST', body: { name } }) }));
$('#new-subcategory').addEventListener('click', () => {
  const parent = state.selectedCategory;
  categoryNameDialog({ title: `Nova subcategoria em ${parent.name}`, submit: (name) => request('/api/categories', { method: 'POST', body: { name, parentId: parent.id } }) });
});
$('#rename-category').addEventListener('click', () => {
  const c = state.selectedCategory;
  categoryNameDialog({ title: 'Renomear categoria', value: c.name, submit: (name) => request(`/api/categories/${c.id}`, { method: 'PATCH', body: { name } }) });
});
$('#delete-category').addEventListener('click', async () => {
  const c = state.selectedCategory;
  const done = async (moveTo) => {
    const r = (await request(`/api/categories/${c.id}${moveTo === undefined ? '' : `?moveTo=${moveTo}`}`, { method: 'DELETE' })).data;
    toast(r.movedProducts || r.movedCategories ? `Categoria excluída: ${r.movedProducts} produto(s) e ${r.movedCategories} subcategoria(s) movidos.` : 'Categoria excluída.');
    state.filters.category = undefined;
    closeDialog();
    await reload();
  };
  if (!c.totalCount && !state.categories.some((x) => x.parentId === c.id)) {
    openDialog(h('h2', {}, `Excluir ${c.name}?`), h('div', { class: 'dialog__actions' }, h('button', { type: 'button', class: 'btn', onclick: closeDialog }, 'Cancelar'), h('button', { type: 'button', class: 'btn btn--danger', id: 'confirm-delete', onclick: () => done().catch(fail) }, 'Excluir')));
    return;
  }
  const inside = new Set([c.id]);
  for (const x of state.categories) if (inside.has(x.parentId)) inside.add(x.id);
  const select = h('select', { id: 'move-to', 'aria-label': 'Mover para' }, h('option', { value: '0' }, 'Nenhuma (raiz / sem categoria)'), state.categories.filter((x) => !inside.has(x.id)).map((x) => h('option', { value: String(x.id) }, x.path.join(' › '))));
  openDialog(
    h('h2', {}, `Excluir ${c.name}`),
    h('p', {}, `Ela tem ${c.productCount} produto(s) direto(s) e ${state.categories.filter((x) => x.parentId === c.id).length} subcategoria(s). Para onde mover?`),
    select,
    h('div', { class: 'dialog__actions' }, h('button', { type: 'button', class: 'btn', onclick: closeDialog }, 'Cancelar'), h('button', { type: 'button', class: 'btn btn--danger', id: 'confirm-delete', onclick: () => done(Number(select.value)).catch(fail) }, 'Mover e excluir')),
  );
});

// ------------------------------------------------------------------ facetas e filtros

function renderFacets() {
  const f = state.data.facets;
  $('#brands').replaceChildren(
    ...f.brands.map((b) =>
      h(
        'li',
        {},
        h(
          'button',
          {
            type: 'button',
            class: `facet__item${state.filters.brand?.toLowerCase() === b.name.toLowerCase() ? ' is-active' : ''}`,
            'aria-pressed': String(state.filters.brand?.toLowerCase() === b.name.toLowerCase()),
            onclick: () => {
              state.filters.brand = state.filters.brand?.toLowerCase() === b.name.toLowerCase() ? undefined : b.name;
              state.page = 1;
              loadProducts().catch(fail);
            },
          },
          h('span', {}, b.name),
          h('span', { class: 'tree__count' }, String(b.count)),
        ),
      ),
    ),
    f.brands.length ? '' : h('li', { class: 'muted' }, 'Nenhuma marca'),
  );
  $('#tags').replaceChildren(
    ...f.tags.map((t) =>
      h(
        'button',
        {
          type: 'button',
          class: `chip${state.filters.tag === t.name ? ' is-active' : ''}`,
          onclick: () => {
            state.filters.tag = state.filters.tag === t.name ? undefined : t.name;
            state.page = 1;
            loadProducts().catch(fail);
          },
        },
        `#${t.name}`,
      ),
    ),
  );
  if (f.price) {
    $('#min-price').placeholder = `de ${formatDecimal(f.price.min)}`;
    $('#max-price').placeholder = `até ${formatDecimal(f.price.max)}`;
  }
}

$('#price-range').addEventListener('submit', (e) => {
  e.preventDefault();
  try {
    state.filters.minPrice = $('#min-price').value.trim() ? parseMoney($('#min-price').value) : undefined;
    state.filters.maxPrice = $('#max-price').value.trim() ? parseMoney($('#max-price').value) : undefined;
  } catch (error) {
    return toast(error.message);
  }
  state.page = 1;
  return loadProducts().catch(fail);
});
$('#on-sale').addEventListener('change', (e) => {
  state.filters.onSale = e.target.checked || undefined;
  state.page = 1;
  loadProducts().catch(fail);
});
$('#only-active').addEventListener('change', (e) => {
  state.filters.active = e.target.checked ? true : undefined;
  state.page = 1;
  loadProducts().catch(fail);
});
let searchTimer;
$('#search').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    state.filters.q = e.target.value.trim() || undefined;
    state.page = 1;
    loadProducts().catch(fail);
  }, 220);
});
$('#sort').addEventListener('change', (e) => {
  state.sort = e.target.value;
  loadProducts().catch(fail);
});

// ------------------------------------------------------------------ etiquetas (lista)

function priceTag(p, { big = false } = {}) {
  return h(
    'div',
    { class: `tag${p.onSale ? ' tag--sale' : ''}${big ? ' tag--big' : ''}` },
    p.onSale ? h('span', { class: 'tag__from' }, 'de ', h('s', {}, formatMoney(p.compareAtPrice)), ' por') : '',
    h('span', { class: 'tag__price' }, h('small', {}, 'R$'), formatDecimal(p.price)),
    h('span', { class: 'tag__unit' }, `/${p.unit}`),
  );
}

function renderProducts() {
  const { items, total, page, pages } = state.data;
  const active = Object.entries(state.filters).filter(([, v]) => v !== undefined);
  const cat = state.categories.find((c) => c.id === state.filters.category);
  const parts = [`${total.toLocaleString('pt-BR')} ${total === 1 ? 'produto' : 'produtos'}`];
  if (cat) parts.push(`em ${cat.path.join(' › ')}`);
  if (state.filters.category === 'none') parts.push('sem categoria');
  if (state.filters.brand) parts.push(`da marca ${state.filters.brand}`);
  if (state.filters.q) parts.push(`para “${state.filters.q}”`);
  $('#summary').replaceChildren(parts.join(' '), active.length ? h('button', { type: 'button', class: 'link', id: 'clear', onclick: clearFilters }, 'limpar filtros') : '');
  $('#products').replaceChildren(
    ...items.map((p) =>
      h(
        'li',
        {},
        h(
          'button',
          { type: 'button', class: `label${p.active ? '' : ' is-inactive'}`, dataset: { id: p.id }, onclick: () => openProduct(p.id) },
          h(
            'div',
            { class: 'label__info' },
            h('p', { class: 'label__path' }, p.categoryPath.length ? p.categoryPath.join(' › ') : 'sem categoria'),
            h('h3', { class: 'label__name' }, p.name),
            h('p', { class: 'label__meta' }, h('span', { class: 'mono' }, p.sku), p.brand ? ` · ${p.brand}` : ''),
            p.barcode ? h('p', { class: 'label__bar mono', 'aria-label': `Código de barras ${p.barcode}` }, p.barcode) : '',
            p.active ? '' : h('span', { class: 'stamp' }, 'inativo'),
          ),
          priceTag(p),
        ),
      ),
    ),
  );
  if (!items.length) $('#products').append(h('li', { class: 'empty' }, total === 0 && !active.length ? 'Gôndola vazia. Cadastre um produto ou importe uma planilha.' : 'Nenhum produto com esses filtros.'));
  $('#pager').replaceChildren(
    pages > 1
      ? [
          h('button', { type: 'button', class: 'btn btn--small', disabled: page <= 1, onclick: () => ((state.page -= 1), loadProducts().catch(fail)) }, '← Anterior'),
          h('span', {}, `Página ${page} de ${pages}`),
          h('button', { type: 'button', class: 'btn btn--small', disabled: page >= pages, onclick: () => ((state.page += 1), loadProducts().catch(fail)) }, 'Próxima →'),
        ]
      : '',
  );
}

function clearFilters() {
  state.filters = {};
  state.page = 1;
  $('#search').value = '';
  $('#min-price').value = '';
  $('#max-price').value = '';
  $('#on-sale').checked = false;
  $('#only-active').checked = false;
  renderTree();
  loadProducts().catch(fail);
}

// ------------------------------------------------------------------ gaveta do produto

const moneyValue = (cents) => (cents === null || cents === undefined ? '' : formatDecimal(cents));

function field(name, label, input, hint = '') {
  return h('label', { class: 'field', dataset: { field: name } }, h('span', { class: 'field__label' }, label), input, hint ? h('small', { class: 'hint', dataset: { hint: name } }, hint) : h('small', { class: 'hint', dataset: { hint: name } }), h('small', { class: 'error', dataset: { error: name } }));
}

function categoryOptions(selected) {
  return [h('option', { value: '' }, 'Sem categoria'), ...state.categories.map((c) => h('option', { value: String(c.id), selected: c.id === selected }, `${'  '.repeat(c.depth - 1)}${c.depth > 1 ? '└ ' : ''}${c.name}`))];
}

async function openProduct(id) {
  try {
    const { data, etag } = await request(`/api/products/${id}`);
    const history = (await get(`/api/products/${id}/price-history`)).items;
    renderDrawer(data, etag, history);
  } catch (error) {
    fail(error);
  }
}

$('#new-product').addEventListener('click', () => renderDrawer(null, null, []));

function renderDrawer(p, etag, history) {
  state.editing = { product: p, etag };
  const v = p ?? { sku: '', name: '', brand: '', description: '', categoryId: typeof state.filters.category === 'number' ? state.filters.category : null, price: null, compareAtPrice: null, cost: null, unit: 'un', barcode: '', weightGrams: null, active: true, tags: [], attributes: {} };
  const input = (name, attrs = {}) => h('input', { name, id: `p-${name}`, ...attrs });
  const attrRows = h('div', { class: 'attrs', id: 'attrs' }, Object.entries(v.attributes).map(([k, val]) => attrRow(k, val)));
  const form = h(
    'form',
    { class: 'form product-form', id: 'product-form', novalidate: true },
    h('div', { class: 'grid2' }, field('sku', 'SKU', input('sku', { value: v.sku, autocomplete: 'off', spellcheck: 'false', maxlength: '32' })), field('categoryId', 'Categoria', h('select', { name: 'categoryId', id: 'p-categoryId' }, categoryOptions(v.categoryId)))),
    field('name', 'Nome', input('name', { value: v.name, maxlength: '120' })),
    h('div', { class: 'grid2' }, field('brand', 'Marca', input('brand', { value: v.brand, maxlength: '60' })), field('unit', 'Vendido por', h('select', { name: 'unit', id: 'p-unit' }, Object.entries(UNITS).map(([k, label]) => h('option', { value: k, selected: k === v.unit }, `${k} · ${label}`))))),
    h(
      'fieldset',
      { class: 'prices' },
      h('legend', {}, 'Preços'),
      h('div', { class: 'grid3' }, field('price', 'Preço de venda', input('price', { value: moneyValue(v.price), inputmode: 'decimal', placeholder: '0,00' })), field('compareAtPrice', 'Preço "de" (promoção)', input('compareAtPrice', { value: moneyValue(v.compareAtPrice), inputmode: 'decimal', placeholder: 'opcional' })), field('cost', 'Custo', input('cost', { value: moneyValue(v.cost), inputmode: 'decimal', placeholder: 'opcional' }))),
      h('p', { class: 'margin', id: 'margin', 'aria-live': 'polite' }),
    ),
    h('div', { class: 'grid2' }, field('barcode', 'Código de barras (EAN/GTIN)', input('barcode', { value: v.barcode ?? '', inputmode: 'numeric', autocomplete: 'off' })), field('weightGrams', 'Peso (g)', input('weightGrams', { value: v.weightGrams ?? '', inputmode: 'numeric' }))),
    field('tags', 'Etiquetas', input('tags', { value: v.tags.join(', '), placeholder: 'separadas por vírgula' })),
    h('fieldset', { class: 'attributes' }, h('legend', {}, 'Atributos'), attrRows, h('button', { type: 'button', class: 'link', id: 'add-attr', onclick: () => attrRows.append(attrRow('', '')) }, '+ atributo'), h('small', { class: 'error', dataset: { error: 'attributes' } })),
    field('description', 'Descrição', h('textarea', { name: 'description', id: 'p-description', rows: '3', maxlength: '5000' }, v.description)),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'active', id: 'p-active', checked: v.active }), ' Ativo (aparece para venda)'),
    h('div', { class: 'conflict', id: 'conflict', hidden: true, role: 'alert' }),
    h('p', { class: 'error form-error', id: 'form-error', role: 'alert' }),
    h('div', { class: 'drawer__actions' }, h('button', { type: 'submit', class: 'btn btn--tag' }, p ? 'Salvar' : 'Cadastrar'), h('button', { type: 'button', class: 'btn', onclick: closeDrawer }, 'Cancelar'), p ? h('button', { type: 'button', class: 'btn btn--danger', id: 'delete-product', onclick: () => deleteProduct(p) }, 'Excluir') : ''),
  );
  const drawer = $('#drawer');
  drawer.hidden = false;
  drawer.replaceChildren(
    h('header', { class: 'drawer__head' }, h('div', {}, h('p', { class: 'drawer__kicker' }, p ? `${p.sku} · versão ${p.version}` : 'Novo produto'), h('h2', { id: 'drawer-title' }, p ? p.name : 'Cadastrar produto')), h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Fechar', onclick: closeDrawer }, '×')),
    p ? h('div', { class: 'drawer__preview' }, priceTag(p, { big: true })) : '',
    form,
    p && history.length ? historyPanel(history) : '',
  );
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    saveProduct();
  });
  form.addEventListener('input', (e) => liveCheck(e.target));
  form.addEventListener(
    'blur',
    (e) => {
      if (['price', 'compareAtPrice', 'cost'].includes(e.target.name)) {
        try {
          if (e.target.value.trim()) e.target.value = formatDecimal(parseMoney(e.target.value));
        } catch {
          // a mensagem já aparece em liveCheck
        }
      }
    },
    true,
  );
  for (const el of $$('input, select', form)) liveCheck(el, { quiet: true });
  $('#p-name').focus();
}

function attrRow(key, value) {
  return h('div', { class: 'attr' }, h('input', { class: 'attr__key', value: key, placeholder: 'atributo (ex.: cor)', maxlength: '30', 'aria-label': 'Atributo' }), h('input', { class: 'attr__value', value, placeholder: 'valor (ex.: azul)', maxlength: '100', 'aria-label': 'Valor' }), h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Remover atributo', onclick: (e) => e.currentTarget.parentElement.remove() }, '×'));
}

const formValue = (name) => $('#product-form').elements.namedItem(name);

function tryMoney(raw) {
  if (!String(raw).trim()) return { cents: null };
  try {
    return { cents: parseMoney(raw) };
  } catch (error) {
    if (!(error instanceof MoneyError)) throw error;
    return { error: error.message };
  }
}

/** Retorno imediato: SKU em maiúsculas, preço formatado, margem e código de barras. */
function liveCheck(el, { quiet = false } = {}) {
  const set = (name, text, tone = '') => {
    const hint = $(`[data-hint="${name}"]`);
    if (hint) {
      hint.textContent = text;
      hint.dataset.tone = tone;
    }
  };
  if (el.name === 'sku') {
    const pos = el.selectionStart;
    el.value = el.value.toUpperCase();
    if (pos !== null && document.activeElement === el) el.setSelectionRange(pos, pos);
    set('sku', el.value && !SKU.test(normalizeSku(el.value)) && !quiet ? 'Letras, números, ponto, hífen ou sublinhado (2 a 32).' : '', 'warn');
  }
  if (el.name === 'barcode') {
    const raw = el.value.trim();
    const check = raw ? checkGtin(raw) : null;
    set('barcode', !check ? '' : check.ok ? `${check.type} válido` : check.error, check?.ok ? 'ok' : 'warn');
  }
  if (['price', 'compareAtPrice', 'cost'].includes(el.name)) {
    for (const n of ['price', 'compareAtPrice', 'cost']) {
      const r = tryMoney(formValue(n).value);
      set(n, r.error ?? (r.cents !== null ? formatMoney(r.cents) : ''), r.error ? 'warn' : '');
    }
    const price = tryMoney(formValue('price').value).cents;
    const cost = tryMoney(formValue('cost').value).cents;
    const compareAt = tryMoney(formValue('compareAtPrice').value).cents;
    const m = price ? margin(price, cost) : null;
    const box = $('#margin');
    const parts = [];
    if (m) parts.push(m.profitCents < 0 ? `Vendendo abaixo do custo: prejuízo de ${formatMoney(-m.profitCents)} por unidade.` : `Margem ${pct(m.margin)} · markup ${m.markup === null ? '—' : pct(m.markup)} · lucro ${formatMoney(m.profitCents)} por unidade.`);
    if (price && compareAt) parts.push(compareAt > price ? `Desconto de ${pct(((compareAt - price) / compareAt) * 100)} na etiqueta.` : 'O preço "de" precisa ser maior que o de venda.');
    box.textContent = parts.join(' ');
    box.dataset.tone = m && m.profitCents < 0 ? 'bad' : compareAt && price && compareAt <= price ? 'warn' : '';
  }
}

function readForm() {
  const f = $('#product-form');
  const val = (n) => f.elements.namedItem(n).value;
  const errors = {};
  const body = { sku: normalizeSku(val('sku')), name: val('name'), brand: val('brand'), description: val('description'), unit: val('unit'), active: f.elements.namedItem('active').checked };
  body.categoryId = val('categoryId') ? Number(val('categoryId')) : null;
  for (const n of ['price', 'compareAtPrice', 'cost']) {
    const r = tryMoney(val(n));
    if (r.error) errors[n] = r.error;
    else body[n] = r.cents;
  }
  if (body.price === null && !errors.price) errors.price = 'Informe o preço.';
  body.barcode = val('barcode').trim() || null;
  const w = val('weightGrams').trim();
  body.weightGrams = w === '' ? null : /^\d+$/.test(w) ? Number(w) : NaN;
  if (Number.isNaN(body.weightGrams)) errors.weightGrams = 'Peso em gramas, só números.';
  body.tags = val('tags').split(',').map((t) => t.trim()).filter(Boolean);
  body.attributes = Object.fromEntries($$('.attr', f).map((row) => [$('.attr__key', row).value.trim(), $('.attr__value', row).value.trim()]).filter(([k, v]) => k && v));
  return { body, errors };
}

function showErrors(errors) {
  for (const el of $$('[data-error]', $('#product-form'))) el.textContent = errors?.[el.dataset.error] ?? '';
  const first = Object.keys(errors ?? {})[0];
  if (first) $(`#p-${first}`)?.focus();
  $('#form-error').textContent = first && !$(`[data-error="${first}"]`) ? Object.values(errors)[0] : '';
}

async function saveProduct({ force = false } = {}) {
  const { body, errors } = readForm();
  showErrors(errors);
  if (Object.keys(errors).length) return;
  const { product, etag } = state.editing;
  const button = $('#product-form [type="submit"]');
  button.disabled = true;
  try {
    const r = product
      ? await request(`/api/products/${product.id}`, { method: 'PATCH', body, headers: force || !etag ? {} : { 'If-Match': etag } })
      : await request('/api/products', { method: 'POST', body });
    toast(product ? `${r.data.name} salvo.` : `${r.data.name} cadastrado.`);
    await reload();
    await openProduct(r.data.id);
  } catch (error) {
    if (error instanceof ApiError && error.status === 422) showErrors(error.details);
    else if (error instanceof ApiError && error.status === 409) showErrors(error.details ?? { sku: error.message });
    else if (error instanceof ApiError && error.code === 'version_conflict') {
      const current = error.details.current;
      $('#conflict').hidden = false;
      $('#conflict').replaceChildren(
        h('p', {}, `${error.message} Agora: ${formatMoney(current.price)}, versão ${current.version}.`),
        h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn', onclick: () => openProduct(current.id) }, 'Ver dados atuais'), h('button', { type: 'button', class: 'btn btn--danger', id: 'force-save', onclick: () => saveProduct({ force: true }) }, 'Salvar mesmo assim')),
      );
    } else fail(error);
  } finally {
    button.disabled = false;
  }
}

async function deleteProduct(p) {
  openDialog(
    h('h2', {}, `Excluir ${p.name}?`),
    h('p', { class: 'muted' }, 'O histórico de preços dele também some. Para só tirar da venda, desmarque "Ativo".'),
    h(
      'div',
      { class: 'dialog__actions' },
      h('button', { type: 'button', class: 'btn', onclick: closeDialog }, 'Cancelar'),
      h(
        'button',
        {
          type: 'button',
          class: 'btn btn--danger',
          id: 'confirm-delete',
          onclick: async () => {
            try {
              await request(`/api/products/${p.id}`, { method: 'DELETE' });
              closeDialog();
              closeDrawer();
              toast(`${p.name} excluído.`);
              await reload();
            } catch (error) {
              fail(error);
            }
          },
        },
        'Excluir',
      ),
    ),
  );
}

function closeDrawer() {
  $('#drawer').hidden = true;
  state.editing = null;
}

/** Linha do preço no tempo (SVG) e a lista das mudanças. */
function historyPanel(history) {
  const W = 320;
  const H = 70;
  const prices = history.map((x) => x.price);
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  const x = (i) => (history.length === 1 ? W / 2 : 8 + (i * (W - 16)) / (history.length - 1));
  const y = (v) => (max === min ? H / 2 : H - 10 - ((v - min) / (max - min)) * (H - 20));
  const chart = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'spark', role: 'img', 'aria-label': `Preço foi de ${formatMoney(prices[0])} a ${formatMoney(prices.at(-1))} em ${history.length} registro(s)` });
  chart.append(svg('polyline', { points: history.map((hh, i) => `${x(i)},${y(hh.price)}`).join(' '), fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linejoin': 'round' }));
  history.forEach((hh, i) => chart.append(svg('circle', { cx: x(i), cy: y(hh.price), r: '3.5', fill: 'currentColor' })));
  return h(
    'section',
    { class: 'history' },
    h('h3', {}, 'Histórico de preço'),
    chart,
    h('ol', {}, [...history].reverse().map((hh) => h('li', {}, h('span', { class: 'mono' }, formatMoney(hh.price)), h('span', {}, REASON[hh.reason] ?? hh.reason), h('time', { datetime: hh.at }, new Date(hh.at).toLocaleDateString('pt-BR'))))),
  );
}

// ------------------------------------------------------------------ reajuste em lote

$('#open-bulk').addEventListener('click', () => {
  const percent = h('input', { id: 'bulk-percent', inputmode: 'decimal', placeholder: 'ex.: 8 ou -5', 'aria-label': 'Percentual' });
  const ending = h('select', { id: 'bulk-ending', 'aria-label': 'Terminar em' }, h('option', { value: '' }, 'sem arredondar'), ['90', '99', '00', '49'].map((c) => h('option', { value: c }, `terminar em ,${c}`)));
  const preview = h('div', { class: 'bulk-preview', id: 'bulk-preview' });
  const apply = h('button', { type: 'button', class: 'btn btn--tag', id: 'bulk-apply', disabled: true }, 'Aplicar');
  const cat = state.categories.find((c) => c.id === state.filters.category);
  const scope = [cat ? cat.path.join(' › ') : null, state.filters.brand ? `marca ${state.filters.brand}` : null, state.filters.q ? `busca “${state.filters.q}”` : null].filter(Boolean).join(', ') || 'todo o catálogo';
  const payload = () => {
    const p = Number(percent.value.replace(',', '.'));
    const filter = Object.fromEntries(Object.entries(state.filters).filter(([, val]) => val !== undefined));
    return { filter, percent: p, ending: ending.value === '' ? null : Number(ending.value) };
  };
  const run = async (dryRun) => {
    const body = payload();
    if (!percent.value.trim() || Number.isNaN(body.percent)) return (preview.textContent = 'Informe o percentual.');
    try {
      const r = (await request('/api/products/bulk-price', { method: 'POST', body: { ...body, dryRun } })).data;
      if (!dryRun) {
        closeDialog();
        toast(`${r.changed} preço(s) reajustado(s).`);
        return reload();
      }
      apply.disabled = r.changed === 0;
      apply.textContent = r.changed ? `Aplicar em ${r.changed} produto(s)` : 'Nada muda';
      preview.replaceChildren(
        h('p', {}, `${r.matched} produto(s) no filtro, ${r.changed} mudam de preço.`),
        h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Produto'), h('th', { class: 'num' }, 'Hoje'), h('th', { class: 'num' }, 'Novo'))), h('tbody', {}, r.items.slice(0, 50).map((i) => h('tr', {}, h('td', {}, i.name), h('td', { class: 'num mono' }, formatMoney(i.from)), h('td', { class: 'num mono' }, formatMoney(i.to)))))),
      );
    } catch (error) {
      preview.textContent = error instanceof ApiError ? Object.values(error.details ?? {})[0] ?? error.message : 'Algo deu errado.';
    }
    return undefined;
  };
  apply.addEventListener('click', () => run(false));
  openDialog(
    h('h2', {}, 'Reajustar preços'),
    h('p', { class: 'muted' }, `Vale para ${scope}. O preço "de" das promoções acompanha. Tudo fica no histórico.`),
    h('div', { class: 'row' }, percent, h('span', {}, '%'), ending, h('button', { type: 'button', class: 'btn', id: 'bulk-preview-btn', onclick: () => run(true) }, 'Ver prévia')),
    preview,
    h('div', { class: 'dialog__actions' }, h('button', { type: 'button', class: 'btn', onclick: closeDialog }, 'Cancelar'), apply),
  );
  percent.focus();
});

// ------------------------------------------------------------------ importar planilha

$('#open-import').addEventListener('click', () => {
  const file = h('input', { type: 'file', id: 'import-file', accept: '.csv,text/csv' });
  const report = h('div', { class: 'report', id: 'import-report' });
  const confirm = h('button', { type: 'button', class: 'btn btn--tag', id: 'import-confirm', disabled: true }, 'Importar');
  let text = '';
  const send = (dryRun) => request(`/api/import${dryRun ? '?dryRun=true' : ''}`, { method: 'POST', body: text, type: 'text/csv' });
  file.addEventListener('change', async () => {
    if (!file.files[0]) return;
    text = await readFileText(file.files[0]);
    try {
      const r = (await send(true)).data;
      report.replaceChildren(
        h('dl', { class: 'stats-row' }, [['novos', r.created], ['atualizados', r.updated], ['sem mudança', r.unchanged], ['com erro', r.invalid.length]].map(([k, val]) => h('div', {}, h('dt', {}, k), h('dd', {}, String(val))))),
        r.categoriesCreated.length ? h('p', {}, 'Categorias novas: ', r.categoriesCreated.join(', ')) : '',
        r.invalid.length ? h('ul', { class: 'invalid' }, r.invalid.slice(0, 30).map((i) => h('li', {}, h('span', { class: 'mono' }, `linha ${i.line}${i.sku ? ` · ${i.sku}` : ''}`), ` ${i.message}`))) : '',
      );
      const n = r.created + r.updated;
      confirm.disabled = n === 0;
      confirm.textContent = n ? `Importar ${n} produto(s)` : 'Nada a importar';
    } catch (error) {
      report.textContent = error.message;
    }
  });
  confirm.addEventListener('click', async () => {
    try {
      const r = (await send(false)).data;
      closeDialog();
      toast(`${r.created} criado(s) e ${r.updated} atualizado(s).`);
      await reload();
    } catch (error) {
      report.textContent = error.message;
    }
  });
  openDialog(h('h2', {}, 'Importar planilha'), h('p', { class: 'muted' }, 'Use o formato da exportação (SKU;Nome;Categoria;Marca;Preço;…). Produtos com SKU existente são atualizados; categorias como "Bebidas > Sucos" são criadas. Antes de gravar, você vê a prévia.'), file, report, h('div', { class: 'dialog__actions' }, h('button', { type: 'button', class: 'btn', onclick: closeDialog }, 'Cancelar'), confirm));
});

// ------------------------------------------------------------------ início

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('#drawer').hidden && !$('#dialog').open && !$('#key-dialog').open) closeDrawer();
});

async function init() {
  await reload();
  document.body.dataset.state = 'ready';
}
init();
