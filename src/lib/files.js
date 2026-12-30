/**
 * Lê um arquivo do usuário como texto. Tenta UTF-8; se aparecerem caracteres inválidos
 * (CSV salvo pelo Excel em "CSV separado por vírgulas" usa Windows-1252), relê como Windows-1252.
 * O texto vai para a API sempre em UTF-8.
 */
export async function readFileText(file) {
  const buffer = await file.arrayBuffer();
  const utf8 = new TextDecoder('utf-8').decode(buffer);
  if (!utf8.includes('\uFFFD')) return utf8;
  return new TextDecoder('windows-1252').decode(buffer);
}
