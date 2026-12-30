![Gôndola — API de produtos e categorias](.github/banner.png)

# Gôndola — API de produtos e categorias

[![Testes](https://github.com/CodeWhispering/products-api/actions/workflows/testes.yml/badge.svg)](https://github.com/CodeWhispering/products-api/actions/workflows/testes.yml)

API REST de catálogo de produtos em Node.js com SQLite embutido. Organiza categorias em árvore, valida SKU e código de barras (EAN/GTIN), guarda preços em centavos com histórico de cada mudança e faz busca com facetas (marcas, etiquetas, faixa de preço). Também reajusta preços em lote com arredondamento para ",90" e importa e exporta a planilha CSV que o Excel abre.

A página é a "gôndola": cada produto aparece como uma etiqueta de preço de mercado. A ficha do produto mostra margem, markup e lucro enquanto você digita.

É a primeira peça de um mini-ERP: o **controle de estoque (#34)** lê os produtos desta API pelo SKU.

![Gôndola — catálogo com categorias, facetas e etiquetas](screenshots/desktop.png)

## O problema

Catálogos de loja pequena costumam viver numa planilha. Com o tempo aparecem:
- o mesmo produto com dois códigos;
- código de barras com um dígito trocado, que o leitor do caixa não reconhece;
- preço salvo como `19.9` em um lugar e `19,90` em outro;
- reajuste feito à mão, produto por produto;
- ninguém sabe quanto o item custava no mês passado.

A Gôndola resolve isso no servidor, com regras testadas:

| Regra | Como funciona |
|---|---|
| **Dinheiro em centavos** | O banco guarda inteiros (`1990` = R$ 19,90), sem erro de arredondamento de ponto flutuante. A API aceita `1990`, `"19,90"`, `"R$ 1.234,56"` ou `"1234.56"`. Recusa `"12,345"`, que é ambíguo: lido como 12 mil, multiplicaria o preço |
| **SKU único** | Letras maiúsculas, números, ponto, hífen e sublinhado (2 a 32). `cafe 500` vira `CAFE-500` |
| **EAN/GTIN conferido** | EAN-8, UPC-A (12), EAN-13 e GTIN-14 com o dígito verificador calculado. Dígito errado é recusado, com o dígito certo na mensagem. Código de barras também é único |
| **Promoção coerente** | O preço "de" (`compareAtPrice`) precisa ser maior que o preço de venda |
| **Histórico de preço** | Cada mudança de preço, preço "de" ou custo gera um registro com o motivo: cadastro, edição, reajuste em lote ou planilha |
| **Edição sem atropelo** | Cada produto tem `version`. O `ETag` vai na resposta e o `If-Match` na alteração. Se outra pessoa salvou antes, a API responde `412` com os dados atuais, em vez de sobrescrever |
| **Categorias em árvore** | Até 4 níveis. Não deixa mover uma categoria para dentro dela mesma. Filtrar "Bebidas" inclui "Bebidas › Sucos" (consulta recursiva). Para excluir uma categoria com produtos, é preciso escolher para onde movê-los |

## Funcionalidades

**API**
- CRUD de produtos e de categorias, com mensagens de erro por campo (`422` com `details`).
- Busca por nome, SKU, marca ou código de barras, sem diferenciar acentos ("agua" encontra "Água").
- Filtros: categoria (com as filhas), sem categoria, marca, etiqueta, ativos, só em promoção e faixa de preço. Ordenação por nome (em ordem alfabética de verdade, com "Água" antes de "Café"), preço, mais novos ou SKU. Paginação com `X-Total-Count`.
- **Facetas** na mesma resposta: marcas e etiquetas com contagem e a faixa de preço do resultado. A faceta de marca ignora o próprio filtro de marca, para continuar mostrando as outras opções.
- Busca direta por SKU (`/api/products/sku/:sku`), usada pelo controle de estoque.
- **Reajuste em lote** sobre qualquer filtro: de −90% a +500%, até 5.000 produtos, com prévia (`dryRun`). O preço "de" das promoções acompanha.
- **Planilha CSV**: exporta com `;` e vírgula decimal, que o Excel em português abre direto. A importação aceita a mesma planilha:
  - atualiza pelo SKU;
  - cria categorias escritas como `Bebidas > Sucos`;
  - lê arquivos salvos pelo Excel em Windows-1252;
  - mostra a prévia (novos, atualizados, sem mudança, erros por linha) antes de gravar.
- Chave de escrita opcional (`API_KEY`), comparada em tempo constante. Leitura pública, CORS por lista e limite de requisições por IP.
- Documentação OpenAPI em `/api/openapi.json`.

**Página**
- Árvore de categorias com contagem e ações (subcategoria, renomear, excluir movendo os produtos).
- Etiquetas de preço com "de/por" nas promoções, código de barras e carimbo de inativo.
- Ficha do produto com retorno imediato:
  - SKU em maiúsculas;
  - preço por extenso;
  - **margem, markup e lucro por unidade** (e aviso de venda abaixo do custo);
  - desconto da promoção;
  - EAN válido ou inválido.
- Gráfico do histórico de preço na ficha.
- Aviso de conflito quando outra pessoa salvou antes, com "ver dados atuais" ou "salvar mesmo assim".
- Diálogo de reajuste com a tabela "hoje → novo" antes de aplicar.
- Diálogo de importação com o relatório da prévia.
- Se o servidor exigir chave, a página pede uma vez, em um diálogo próprio que não fecha o que estava aberto. A chave fica só na aba (`sessionStorage`).

### Arredondamento do reajuste

"Terminar em ,90" escolhe o preço terminado em ,90 **mais perto** do valor calculado, sem inverter o sentido do reajuste. Num aumento, o preço nunca fica abaixo do atual; num desconto, nunca fica acima. Exemplos com +10%:

| Hoje | +10% | Terminando em ,90 |
|---|---|---|
| R$ 8,49 | R$ 9,34 | R$ 8,90 |
| R$ 12,90 | R$ 14,19 | R$ 13,90 |
| R$ 64,90 | R$ 71,39 | R$ 70,90 |

Também dá para terminar em ,99, ,49 ou ,00, ou não arredondar.

## Endpoints

| Método e rota | O que faz |
|---|---|
| `GET /api/products` | Lista com filtros, facetas e paginação |
| `POST /api/products` | Cadastra (`201`, `Location`, `ETag`) |
| `GET /api/products/:id` | Um produto (`ETag`; `If-None-Match` → `304`) |
| `GET /api/products/sku/:sku` | Um produto pelo SKU |
| `PATCH /api/products/:id` | Altera só os campos enviados (`If-Match` opcional → `412` se mudou) |
| `DELETE /api/products/:id` | Exclui (para só tirar de venda, use `active: false`) |
| `GET /api/products/:id/price-history` | Histórico de preço |
| `POST /api/products/bulk-price` | Reajuste em lote (`filter`, `percent`, `ending`, `dryRun`) |
| `GET /api/categories` | Árvore achatada com `depth`, `path`, `productCount` e `totalCount` |
| `POST /api/categories` · `PATCH /api/categories/:id` | Cria, renomeia ou move (`parentId`) |
| `DELETE /api/categories/:id?moveTo=` | Exclui; `moveTo` diz para onde vão produtos e subcategorias (`0` = raiz) |
| `GET /api/export.csv` | Planilha (aceita os mesmos filtros da lista) |
| `POST /api/import?dryRun=true` | Planilha `text/csv`: prévia ou gravação |
| `GET /api/health` · `GET /api/stats` · `GET /api/openapi.json` | Saúde, números e documentação |

Filtros da lista: `q`, `category` (id ou `none`), `brand`, `tag`, `active`, `onSale`, `minPrice`, `maxPrice`, `sort` (`name`, `price_asc`, `price_desc`, `newest`, `sku`), `page`, `pageSize` (até 100).

```bash
# cadastrar (com API_KEY definida)
curl -X POST http://localhost:3012/api/products \
  -H "Content-Type: application/json" -H "X-Api-Key: $API_KEY" \
  -d '{"sku":"CAF-500","name":"Café torrado 500 g","price":"17,90","cost":"11,20","barcode":"7891000100103"}'

# reajustar a categoria 3 em 8%, terminando em ,90 (só a prévia)
curl -X POST http://localhost:3012/api/products/bulk-price \
  -H "Content-Type: application/json" -H "X-Api-Key: $API_KEY" \
  -d '{"filter":{"category":3},"percent":8,"ending":90,"dryRun":true}'
```

### Formato da planilha

```
SKU;Nome;Categoria;Marca;Preço;Preço de;Custo;Unidade;Código de barras;Peso (g);Ativo;Etiquetas;Descrição
CAF-500;Café torrado 500 g;Mercearia > Café;Serra Alta;17,90;;11,20;un;7891000100103;500;sim;tradicional, moído;
```

Só a coluna SKU é obrigatória para atualizar. Para criar, também são necessários Nome e Preço. O cabeçalho aceita variações ("Código", "Produto", "Valor", "Fabricante"…). Na atualização, uma coluna que não está na planilha não mexe no campo; uma célula vazia limpa o campo opcional (preço "de", custo, código de barras).

## Tecnologias

- **Node.js 22.13+** com `node:http`, `node:sqlite` e `node:crypto`. Nenhuma dependência de produção no servidor.
- Validações (dinheiro, SKU, EAN, produto) em JavaScript puro, compartilhadas entre o servidor e a página.
- Página em JavaScript sem framework, com **Vite**. Fontes Barlow e Barlow Condensed (Fontsource).
- **Vitest** + **jsdom** nos testes.

## Configuração

Copie `.env.example` para `.env` se quiser mudar algo.

| Variável | Padrão | Uso |
|---|---|---|
| `PORT` / `HOST` | `3012` / `127.0.0.1` | Onde o servidor escuta |
| `DATABASE_FILE` | `data/catalog.db` | Banco SQLite, criado sozinho |
| `API_KEY` | vazio | Chave para gravar (mínimo de 16 caracteres). **Vazio = qualquer um altera o catálogo**; use só em máquina local. Defina antes de expor a API. Com `HOST` fora do seu computador, o servidor não sobe sem ela |
| `CORS_ORIGINS` | vazio | Origens que podem chamar a API pelo navegador (ex.: a página do estoque) |
| `RATE_LIMIT` · `TRUST_PROXY` | `240` · `false` | Requisições por minuto por IP; ler o IP do proxy reverso |

## Instalação e execução

> **No Windows:** dois cliques em `iniciar.bat` instalam as dependências (só na primeira vez) e abrem o projeto.

Requer Node.js 22.13 ou mais novo.

```bash
npm install
npm run dev      # API em :3012 e página em http://localhost:5173
```

Para usar como em produção:

```bash
npm run build
npm start        # API e página em http://localhost:3012
```

O catálogo começa vazio. Para começar rápido, importe uma planilha pelo botão **Importar**.

## Estrutura

```
products-api/
├── server/
│   ├── index.js         # .env e servidor
│   ├── app.js           # Rotas, chave de escrita, ETag/If-Match, filtros da URL
│   ├── catalog.js       # Categorias em árvore, produtos, facetas, histórico, reajuste, importação
│   ├── products-csv.js  # Colunas da planilha (exportar e ler)
│   ├── csv-core.js      # Leitor de CSV (aspas, delimitador automático)
│   ├── shared/          # Dinheiro, GTIN, regras do produto, texto (os mesmos da página)
│   └── db.js · http.js · openapi.js
├── src/                 # Página: gôndola, ficha, reajuste, importação
└── tests/
```

## Evolução

Reaproveita peças de projetos anteriores do portfólio:
- o leitor de CSV e as funções de texto vêm da **API de contatos (#30)**;
- o leitor de arquivo que detecta Windows-1252 é o mesmo da página da API de contatos;
- a infraestrutura HTTP (roteador, limite de requisições, CORS, arquivos estáticos) é a mesma das outras APIs.

As novidades são a árvore de categorias, o dinheiro em centavos com histórico, o GTIN e o controle de versão por ETag.

## Testes

```bash
npm test
```

38 testes:

- **Regras**:
  - leitura de dinheiro (formatos brasileiro e americano, ambíguos recusados, limites);
  - margem e markup;
  - arredondamento do reajuste sem inverter o sentido;
  - dígito verificador de EAN-8, UPC-A, EAN-13 e GTIN-14;
  - validação completa e parcial do produto.
- **API real** com SQLite em memória:
  - árvore com contagens, limite de nível, ciclo recusado, exclusão movendo produtos;
  - SKU e código de barras únicos;
  - busca sem acento, facetas, filtro por subárvore;
  - `ETag`, `304` e **`412` com os dados atuais**;
  - histórico com motivo;
  - reajuste com prévia e limites;
  - exportação e **importação com prévia, categorias criadas e erros por linha**;
  - chave obrigatória e chave errada.
- **Navegador (jsdom)** contra a API real em processo separado:
  - gôndola, árvore e facetas;
  - filtros combinados e "limpar filtros";
  - **margem e EAN ao vivo**;
  - diálogo da chave (inclusive chave errada);
  - SKU repetido no campo;
  - conflito de edição e "salvar mesmo assim";
  - reajuste com prévia;
  - importação;
  - exclusão de categoria movendo os produtos.
- **Infraestrutura HTTP** compartilhada.

## Capturas de tela

Produtos, marcas e códigos de barras das capturas são fictícios (os códigos usam o prefixo 789 com dígito verificador calculado).

| Ficha do produto | Reajuste em lote | Celular |
|---|---|---|
| ![Ficha com margem e histórico](screenshots/product.png) | ![Prévia do reajuste](screenshots/bulk.png) | ![Celular](screenshots/mobile.png) |

## Licença

MIT
