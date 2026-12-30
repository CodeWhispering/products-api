// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnTestServer } from './helpers/spawn-server.js';

const KEY = 'chave-da-interface-123';
const nodeFetch = globalThis.fetch;
const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
let server;

async function waitFor(check, { timeout = 3000, message = 'condição' } = {}) {
  const start = Date.now();
  for (;;) {
    try {
      const value = check();
      if (value) return value;
    } catch {
      // ainda não
    }
    if (Date.now() - start > timeout) throw new Error(`tempo esgotado esperando ${message}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}

const names = () => $$('#products .label__name').map((n) => n.textContent);
const api = (method, p, body) => nodeFetch(server.base + p, { method, headers: { 'X-Api-Key': KEY, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }).then((r) => r.json());

function type(el, value) {
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
}
function fillProduct(values) {
  const form = $('#product-form');
  for (const [name, value] of Object.entries(values)) type(form.elements.namedItem(name), value);
  return form;
}
const submit = (form) => form.dispatchEvent(new Event('submit', { cancelable: true }));
const clickTree = (label) => $$('#tree .tree__item').find((b) => b.firstChild.textContent === label).click();

beforeAll(async () => {
  server = await spawnTestServer(path.resolve(__dirname, 'helpers/test-server.mjs'), { TEST_API_KEY: KEY });
  globalThis.fetch = (p, init) => nodeFetch(server.base + p, init);
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function close() {
    if (!this.hasAttribute('open')) return;
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  };
  document.documentElement.innerHTML = readFileSync(path.resolve(__dirname, '../index.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
  await import('../src/main.js');
  await waitFor(() => document.body.dataset.state === 'ready', { message: 'a página carregar' });
});
afterAll(() => server?.stop());

describe('gôndola', () => {
  it('mostra números, árvore de categorias, etiquetas e facetas', () => {
    expect($('#stats').textContent).toContain('4 produtos');
    expect($('#stats').textContent).toContain('1 em promoção');
    expect($('#stats').textContent).toContain('escrita com chave');
    const tree = $$('#tree .tree__item').map((b) => b.textContent);
    expect(tree).toEqual(['Todos os produtos', 'Bebidas3', 'Sucos2', 'Mercearia1', 'Sem categoria']);
    // ordem alfabética sem tropeçar no acento: "Água" vem antes de "Café"
    expect(names()).toEqual(['Água mineral 500 ml', 'Café torrado 500 g', 'Suco de laranja 1 L', 'Suco de uva integral 1 L']);
    const sale = $$('#products .label').find((l) => l.textContent.includes('laranja'));
    expect($('.tag--sale .tag__from', sale).textContent).toMatch(/de R\$\s9,99 por/);
    expect($$('#brands .facet__item').map((b) => b.textContent)).toEqual(['Vale Verde2', 'Fonte Clara1', 'Serra Alta1']);
    expect($('#min-price').placeholder).toBe('de 2,29');
  });

  it('categoria inclui as filhas; marca, busca e "limpar filtros" combinam', async () => {
    clickTree('Bebidas');
    await waitFor(() => names().length === 3, { message: 'Bebidas' });
    expect($('#summary').textContent).toContain('3 produtos em Bebidas');
    expect($('#cat-actions').hidden).toBe(false);
    $$('#brands .facet__item').find((b) => b.textContent.startsWith('Vale Verde')).click();
    await waitFor(() => names().length === 2, { message: 'marca' });
    expect($('#summary').textContent).toContain('da marca Vale Verde');
    expect($('#export').getAttribute('href')).toBe(`/api/export.csv?category=${$('#tree .is-active').dataset.id}&brand=Vale+Verde`);
    type($('#search'), 'uva');
    await waitFor(() => names().length === 1, { message: 'busca' });
    expect(names()).toEqual(['Suco de uva integral 1 L']);
    $('#clear').click();
    await waitFor(() => names().length === 4, { message: 'limpar filtros' });
    expect($('#search').value).toBe('');
    $('#on-sale').checked = true;
    $('#on-sale').dispatchEvent(new Event('change'));
    await waitFor(() => names().length === 1, { message: 'só promoção' });
    $('#clear').click();
    await waitFor(() => names().length === 4);
  });

  it('cadastro: margem e EAN ao vivo, pede a chave na primeira gravação', async () => {
    $('#new-product').click();
    expect($('#drawer').hidden).toBe(false);
    expect($('#drawer-title').textContent).toBe('Cadastrar produto');
    const form = fillProduct({ sku: 'mac-pen-500', name: 'Macarrão penne 500 g', price: '10', cost: '6' });
    expect(form.elements.namedItem('sku').value).toBe('MAC-PEN-500');
    expect($('#margin').textContent).toMatch(/^Margem 40% · markup 66,7% · lucro R\$\s4,00 por unidade\.$/);
    type(form.elements.namedItem('cost'), '12');
    expect($('#margin').textContent).toMatch(/prejuízo de R\$\s2,00/);
    expect($('#margin').dataset.tone).toBe('bad');
    type(form.elements.namedItem('cost'), '6');
    type(form.elements.namedItem('compareAtPrice'), '9');
    expect($('#margin').textContent).toContain('O preço "de" precisa ser maior');
    type(form.elements.namedItem('compareAtPrice'), '');
    type(form.elements.namedItem('barcode'), '7891000100104');
    expect($('[data-hint="barcode"]').textContent).toMatch(/dígito verificador/i);
    type(form.elements.namedItem('barcode'), '7891000100110');
    expect($('[data-hint="barcode"]').textContent).toBe('EAN-13 válido');
    type(form.elements.namedItem('weightGrams'), 'meio quilo');
    submit(form);
    expect($('[data-error="weightGrams"]').textContent).toBe('Peso em gramas, só números.');
    type(form.elements.namedItem('weightGrams'), '500');

    submit(form);
    const keyInput = await waitFor(() => $('#key-dialog[open] #key-input'), { message: 'diálogo da chave' });
    keyInput.value = 'errada-errada-errada';
    submit(keyInput.form);
    await waitFor(() => $('#key-dialog[open] .error')?.textContent.includes('Chave inválida'), { message: 'chave inválida' });
    $('#key-input').value = KEY;
    submit($('#key-input').form);
    await waitFor(() => $('#drawer-title').textContent === 'Macarrão penne 500 g', { message: 'produto cadastrado' });
    expect($('.drawer__kicker').textContent).toBe('MAC-PEN-500 · versão 1');
    expect($('#toast').textContent).toBe('Macarrão penne 500 g cadastrado.');
    expect($('#stats').textContent).toContain('5 produtos');
    expect(sessionStorage.getItem('gondola:chave')).toBe(KEY);
  });

  it('SKU repetido volta como erro no campo', async () => {
    $('#new-product').click();
    const form = fillProduct({ sku: 'caf-500', name: 'Outro café', price: '5' });
    submit(form);
    await waitFor(() => $('[data-error="sku"]').textContent, { message: 'erro de SKU' });
    expect($('[data-error="sku"]').textContent).toMatch(/SKU/);
    expect($('#dialog').open).toBe(false);
  });

  it('edição com If-Match: alteração de outra pessoa mostra o conflito', async () => {
    const id = $$('#products .label').find((l) => l.textContent.includes('Café torrado')).dataset.id;
    $(`#products .label[data-id="${id}"]`).click();
    await waitFor(() => $('#drawer-title')?.textContent === 'Café torrado 500 g', { message: 'gaveta do café' });
    expect($('.history li').textContent).toMatch(/R\$\s17,90cadastro/);
    await api('PATCH', `/api/products/${id}`, { price: '18,50' });
    const form = fillProduct({ price: '19,90' });
    submit(form);
    await waitFor(() => !$('#conflict').hidden, { message: 'conflito' });
    expect($('#conflict').textContent).toMatch(/Agora: R\$\s18,50, versão 2/);
    $('#force-save').click();
    await waitFor(() => $('.drawer__kicker').textContent === 'CAF-500 · versão 3', { message: 'salvar mesmo assim' });
    expect($$('.history li').map((li) => li.firstChild.textContent.replace(/\s/gu, ' '))).toEqual(['R$ 19,90', 'R$ 18,50', 'R$ 17,90']);
    expect($('.spark').getAttribute('aria-label')).toMatch(/de R\$\s17,90 a R\$\s19,90 em 3/);
  });

  it('reajuste em lote: prévia com arredondamento e aplicação no filtro', async () => {
    clickTree('Sucos');
    await waitFor(() => names().length === 2);
    $('#open-bulk').click();
    expect($('#dialog .muted').textContent).toContain('Vale para Bebidas › Sucos');
    $('#bulk-percent').value = '10';
    $('#bulk-ending').value = '90';
    $('#bulk-preview-btn').click();
    await waitFor(() => $('#bulk-preview table'), { message: 'prévia' });
    const rows = $$('#bulk-preview tbody tr').map((tr) => [...tr.cells].map((c) => c.textContent.replace(/ /g, ' ')));
    expect(rows).toEqual([
      // 8,49 + 10% = 9,34 → ,90 mais perto sem cair abaixo do preço atual: 8,90
      ['Suco de laranja 1 L', 'R$ 8,49', 'R$ 8,90'],
      // 12,90 + 10% = 14,19 → 13,90
      ['Suco de uva integral 1 L', 'R$ 12,90', 'R$ 13,90'],
    ]);
    expect($('#bulk-apply').textContent).toBe('Aplicar em 2 produto(s)');
    $('#bulk-apply').click();
    await waitFor(() => $('#toast').textContent === '2 preço(s) reajustado(s).', { message: 'aplicar' });
    await waitFor(() => $$('#products .tag__price').map((t) => t.textContent).join('|') === 'R$8,90|R$13,90', { message: 'preços novos' });
    $('#clear').click();
    await waitFor(() => names().length === 5);
  });

  it('importa planilha com prévia antes de gravar', async () => {
    $('#open-import').click();
    const csv = 'SKU;Nome;Categoria;Marca;Preço\nAGU-500;Água mineral 500 ml;Bebidas;Fonte Clara;2,49\nBIS-AGU;Biscoito água e sal;Mercearia > Biscoitos;Moenda;4,79\n;Sem SKU;;;1,00\n';
    const file = new File([new TextEncoder().encode(csv)], 'planilha.csv', { type: 'text/csv' });
    const input = $('#import-file');
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    input.dispatchEvent(new Event('change'));
    await waitFor(() => $('#import-report dl'), { message: 'prévia da importação' });
    const stats = Object.fromEntries($$('#import-report dl > div').map((d) => [$('dt', d).textContent, $('dd', d).textContent]));
    expect(stats).toEqual({ novos: '1', atualizados: '1', 'sem mudança': '0', 'com erro': '1' });
    expect($('#import-report').textContent).toContain('Categorias novas: Mercearia › Biscoitos');
    expect($('#import-report .invalid').textContent).toContain('linha 4');
    expect($('#stats').textContent).toContain('5 produtos');
    $('#import-confirm').click();
    await waitFor(() => $('#toast').textContent === '1 criado(s) e 1 atualizado(s).', { message: 'importar' });
    await waitFor(() => names().includes('Biscoito água e sal'));
    expect($$('#tree .tree__item').map((b) => b.textContent)).toContain('Biscoitos1');
  });

  it('excluir categoria com produtos pergunta para onde mover', async () => {
    clickTree('Biscoitos');
    await waitFor(() => names().length === 1);
    $('#delete-category').click();
    expect($('#dialog h2').textContent).toBe('Excluir Biscoitos');
    const options = $$('#move-to option').map((o) => o.textContent);
    expect(options).toContain('Mercearia');
    expect(options).not.toContain('Mercearia › Biscoitos');
    $('#move-to').value = $$('#move-to option').find((o) => o.textContent === 'Mercearia').value;
    $('#confirm-delete').click();
    await waitFor(() => $('#toast').textContent.startsWith('Categoria excluída: 1 produto(s)'), { message: 'exclusão' });
    await waitFor(() => !$$('#tree .tree__item').some((b) => b.textContent.startsWith('Biscoitos')));
    expect($$('#tree .tree__item').find((b) => b.textContent.startsWith('Mercearia')).textContent).toBe('Mercearia2') // café + biscoito movido;
  });
});
