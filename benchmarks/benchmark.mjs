// Carga sintética. Não conecta ao jogo e não usa credenciais.
import '../src/conexao.mjs'; // Inclui as bibliotecas realmente usadas pelo cliente.
import { Captura } from '../src/captura.mjs';
import { performance } from 'node:perf_hooks';
import { writeFile } from 'node:fs/promises';
let clock = Date.now();
const state = new Captura({ mapId: 'h03', capBoss: true, capSpirit: true, now: () => clock });
state.connected = state.started = true;
const rows = Array.from({ length: 22 }, (_, i) => ({
  id: `enemy-${i}`, speciesId: 'kuririn', name: 'Kuririn',
  alive: true, spirit: i === 0, isBoss: i === 1, downedUntil: 0
}));
const iterations = 15000;
global.gc?.();
const start = performance.now();
const cpuStart = process.cpuUsage();
const before = process.memoryUsage();
for (let i = 0; i < iterations; i++) {
  clock += 200;
  const events = [];
  if (state.pending) events.push({ kind: 'captureFail', enemyId: state.pending.id });
  const enemies = rows.map((e, j) => {
    if (i % 25 === 0) return { ...e, id: `enemy-${j}`, alive: j > 1, downedUntil: j > 1 ? 0 : clock + 3000 };
    return { id: e.id, hp: 50, x: 100, y: 200 };
  });
  const packet = {
    snapshot: { mapId: 'h03', serverNow: clock, enemies },
    downMsLeft: null, events, delta: { inventory: [{ id: 'cap-grande', qty: 99999 }] }
  };
  state.tick(Buffer.from(JSON.stringify(packet)));
  state.pump((_body, ack) => ack(null, { ok: true }));
}
global.gc?.();
const usage = process.cpuUsage(cpuStart);
const after = process.memoryUsage();
const result = {
  tipo: 'benchmark sintético, sem servidor e sem conta real',
  snapshots: iterations, inimigosPorSnapshot: 22,
  minutosEquivalentesA5Hz: iterations / 5 / 60,
  tempoProcessamentoMs: Math.round(performance.now() - start),
  cpuMs: Math.round((usage.user + usage.system) / 1000),
  rssInicialMB: +(before.rss / 1048576).toFixed(1), rssFinalMB: +(after.rss / 1048576).toFixed(1),
  heapFinalMB: +(after.heapUsed / 1048576).toFixed(1),
  inimigosRetidos: state.enemies.size, tentativasRetidas: state.attempts.size,
  capturasEnviadasSimuladas: state.stats.enviados
};
await writeFile(new URL('./benchmark.json', import.meta.url), JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result, null, 2));
