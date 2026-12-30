/**
 * Leitura e escrita de CSV (RFC 4180) para planilhas em português.
 * Origem: contacts-api (#30 do portfólio).
 */

/** Lê CSV (RFC 4180): aspas, "" dentro de aspas e quebras de linha dentro de campos. */
export function parseCsv(text, delimiter = detectDelimiter(text)) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const s = String(text ?? '').replace(/^﻿/, '');
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === delimiter) {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((v) => v.trim() !== ''));
}

/** Escolhe ";", "," ou tab pelo que mais aparece fora de aspas na primeira linha. */
export function detectDelimiter(text) {
  const firstLine = [];
  let quoted = false;
  for (const c of String(text ?? '').replace(/^﻿/, '')) {
    if (c === '"') quoted = !quoted;
    else if ((c === '\n' || c === '\r') && !quoted) break;
    else if (!quoted) firstLine.push(c);
  }
  const count = (d) => firstLine.filter((c) => c === d).length;
  return [';', ',', '\t'].sort((a, b) => count(b) - count(a))[0];
}

/** Valor seguro para planilhas: aspas quando precisa e ' antes de = + - @ (injeção de fórmula). */
export function csvCell(value) {
  let v = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(v)) v = `'${v}`;
  return /[";\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}
