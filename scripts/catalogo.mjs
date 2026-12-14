// Ferramenta de desenvolvimento: extrai somente o catálogo público, sem carregar o jogo.
import { readFile, writeFile } from 'node:fs/promises';
import vm from 'node:vm';
const source = await readFile(process.argv[2] ?? new URL('../tmp/analysis/shared-modos.js', import.meta.url), 'utf8');
const start = source.indexOf('gn=[') + 3;
if (start < 3) throw new Error('Catálogo público não encontrado.');
let end = start, depth = 0, quote = null, escaped = false;
for (; end < source.length; end++) {
  const char = source[end];
  if (quote) {
    if (escaped) escaped = false;
    else if (char === '\\') escaped = true;
    else if (char === quote) quote = null;
  } else if (char === '"' || char === "'") quote = char;
  else if (char === '[') depth++;
  else if (char === ']' && --depth === 0) { end++; break; }
}
const catalog = vm.runInNewContext('(' + source.slice(start, end) + ')', {}, { timeout: 1000 });
const maps = catalog.map(m => ({ id: m.id, nome: m.name, regiao: m.region, nivelMinimo: m.accountBand[0], nivelMaximo: m.accountBand[1] }));
if (!maps.length || !maps.every(m => typeof m.id === 'string' && typeof m.nome === 'string')) throw new Error('Catálogo inválido.');
await writeFile(new URL('../data/mapas.json', import.meta.url), JSON.stringify(maps, null, 2) + '\n');
console.log(`${maps.length} mapas extraídos do catálogo público.`);
