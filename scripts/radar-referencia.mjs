// Gera vetores de teste a partir das funções públicas originais do jogo.
// Ferramenta de desenvolvimento: nunca é importada pelo cliente em execução.
import { readFile, writeFile } from 'node:fs/promises';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
const source = await readFile(process.argv[2] ?? new URL('../tmp/analysis/shared-modos.js', import.meta.url), 'utf8');
const maps = JSON.parse(await readFile(new URL('../data/mapas.json', import.meta.url), 'utf8'));
function trecho(a, b) {
  const inicio = source.indexOf(a);
  const fim = source.indexOf(b, inicio);
  if (inicio < 0 || fim < inicio) throw new Error(`Trecho público não encontrado: ${a}`);
  return source.slice(inicio, fim);
}
const gn = maps.map(m => ({ id: m.id, name: m.nome, region: m.regiao,
  accountBand: [m.nivelMinimo, m.nivelMaximo], levelRange: [m.nivelMinimo, m.nivelMaximo],
  minPL: 1, poderSugerido: 1, speciesIds: [] }));
const context = vm.createContext({ gn, v: Object.assign, _: Object.assign });
const codigo = [
  trecho('var Za=e=>e.minConta-1', 'var q0='),
  trecho('function ze(e)', 'var st='),
  trecho('function RD(e)', 'function wD('),
  trecho('function Bv(e,t)', 'function Vv('),
  'var co=gn.map(e=>e.id); var ' + trecho('In=gn,tv=[]', 'var p6='),
  trecho('var uM=5e3', 'var Rt=')
].join('\n');
vm.runInContext(codigo, context, { timeout: 1000 });
const niveis = [1, 6, 7, 100, 158, 293, 1000, 3000, 10000];
for (const d of vm.runInContext('Be', context)) niveis.push(d.minConta, Math.max(1, d.minConta - 1));
const datas = ['2026-01-01T00:00:00Z', '2026-11-25T23:59:59Z', '2026-11-26T00:00:00Z'];
const casos = [];
for (const nivel of [...new Set(niveis)]) for (const data of datas) {
  context.nivel = nivel;
  context.agora = Date.parse(data);
  casos.push({ nivel, data, mapa: vm.runInContext('IV(nivel,agora)', context, { timeout: 1000 }) });
}
await writeFile(new URL('../tests/fixtures/radar-casos.json', import.meta.url), JSON.stringify({
  fonte: 'https://dragonballidle.online/chunk-WRWZQS6M.js',
  sha256: createHash('sha256').update(source).digest('hex'), casos
}, null, 2) + '\n');
console.log(`${casos.length} vetores gerados com o cálculo original do jogo.`);
