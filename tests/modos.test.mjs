import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { lerOpcoes } from '../src/opcoes.mjs';
import { Captura } from '../src/captura.mjs';
import { mapaDiario, mapasDisponiveis, criarSeletorDiario, dimensoes } from '../src/radar.mjs';
import { formatarStatus } from '../src/logs.mjs';
import { criarSeletorUltimoMapa } from '../src/ultimo-mapa.mjs';

test('CLI rejeita parâmetros substituídos por comandos', () => {
  assert.deepEqual(lerOpcoes(['--mapa', 'h03']), { mapa: 'h03' });
  for (const flag of ['--farm-esferas', '--last-map', '--cap-boss', '--cap-spirit', '--capsula', '--status-segundos']) assert.throws(() => lerOpcoes([flag]), /inválida/);
});

test('captura: sem parâmetros não lança nem pode ativar; cada filtro captura só seus alvos', () => {
  for (const [capBoss, capSpirit, esperados] of [[false, false, []], [true, false, ['boss', 'ambos']], [false, true, ['spirit', 'ambos']], [true, true, ['spirit', 'boss', 'ambos']]]) {
    const state = new Captura({ mapId: 'h03', capBoss, capSpirit, now: () => 100000 });
    state.connected = state.started = true;
    state.tick({ snapshot: { mapId: 'h03', serverNow: 100000, enemies: [
      { id: 'normal', spirit: false, isBoss: false }, { id: 'spirit', spirit: true, isBoss: false },
      { id: 'boss', spirit: false, isBoss: true }, { id: 'ambos', spirit: true, isBoss: true }
    ].map(e => ({ ...e, speciesId: 'kuririn', alive: false, downedUntil: 130000 })) }, events: [], downMsLeft: null });
    assert.deepEqual(state.eligible().map(e => e.id), esperados);
    if (!capBoss && !capSpirit) {
      assert.equal(state.resume(), false);
      state.pump(() => assert.fail('Farm sem captura não pode lançar cápsula.'));
      assert.match(formatarStatus(state.status()), /sem capturas/);
    }
  }
});

const mapas = JSON.parse(await readFile(new URL('../data/mapas.json', import.meta.url), 'utf8'));
const referencia = JSON.parse(await readFile(new URL('./fixtures/radar-casos.json', import.meta.url), 'utf8'));

test('last-map escolhe o maior nível liberado em cada limite e universo', () => {
  const seletor = criarSeletorUltimoMapa(mapas);
  const expandidos = mapasDisponiveis(10000, mapas).sort((a, b) => a.nivelMinimo - b.nivelMinimo);
  for (const [i, mapa] of expandidos.entries()) {
    assert.equal(seletor({ nivel: mapa.nivelMinimo }).id, mapa.id);
    if (i > 0) assert.equal(seletor({ nivel: mapa.nivelMinimo - 1 }).id, expandidos[i - 1].id);
  }
  assert.equal(seletor({ nivel: 10000 }).id, expandidos.at(-1).id);
  for (const nivel of [null, 0, -1, 1.5, NaN]) assert.throws(() => seletor({ nivel }), /Nível/);
  assert.equal(criarSeletorUltimoMapa([...mapas].reverse())({ nivel: 158 }).id, 'h101');
});

test('mapa diário coincide com os vetores das funções públicas originais, inclusive universos', () => {
  assert.ok(referencia.casos.length >= 30);
  for (const c of referencia.casos) assert.equal(mapaDiario(c.nivel, Date.parse(c.data), mapas).id, c.mapa, JSON.stringify(c));
});

test('cálculo usa dia UTC, catálogo na ordem original e apenas níveis já disponíveis', () => {
  const inicio = Date.parse('2026-11-25T00:00:00Z');
  const a = mapaDiario(158, inicio, mapas);
  const b = mapaDiario(158, inicio + 86399999, mapas);
  assert.equal(a.id, b.id);
  assert.equal(a.proximaTrocaEm, inicio + 86400000);
  assert.equal(a.bonusDiario, 2);
  assert.ok(a.nivelMinimo <= 158);
  const dims = dimensoes(mapas);
  assert.equal(mapasDisponiveis(1, mapas).every(m => m.universo === 7), true);
  assert.ok(mapasDisponiveis(dims[1].nivelMinimo, mapas).some(m => m.universo === 6));
  assert.throws(() => mapaDiario(null, inicio, mapas), /Nível/);
  assert.throws(() => mapaDiario(1, NaN, mapas), /Horário/);
});

test('seletor diário usa cache limitado e recalcula quando o dia ou nível muda', () => {
  const seletor = criarSeletorDiario(mapas);
  const now = Date.parse('2026-11-25T12:00:00Z');
  const a = seletor({ nivel: 158, agora: now });
  assert.equal(seletor({ nivel: 158, agora: now + 1000 }), a);
  assert.notEqual(seletor({ nivel: 159, agora: now }), a);
  assert.notEqual(seletor({ nivel: 158, agora: now + 86400000 }), a);
});

test('diário bloqueado usa último mapa liberado, aprende novas recusas e retorna ao bônus', () => {
  const seletor = criarSeletorDiario(mapas);
  const agora = Date.parse('2026-12-09T00:02:37Z');
  const requisitos = new Map();
  assert.equal(seletor({ nivel: 154, agora, requisitos }).id, 'h101');
  requisitos.set('h101', 159);
  const fallback = seletor({ nivel: 154, agora, requisitos });
  assert.equal(fallback.id, 'h03');
  assert.equal(fallback.farmLevel, true);
  assert.equal(fallback.bonusDiario, undefined);
  requisitos.set('h03', 155);
  assert.equal(seletor({ nivel: 154, agora, requisitos }).id, criarSeletorUltimoMapa(mapas)({ nivel: 154, requisitos }).id);
  assert.equal(seletor({ nivel: 155, agora, requisitos }).id, 'h03');
  assert.equal(seletor({ nivel: 158, agora, requisitos }).id, 'h03');
  assert.equal(seletor({ nivel: 159, agora, requisitos }).id, 'h101');
  assert.equal(seletor({ nivel: 159, agora, requisitos }).bonusDiario, 2);
  const amanha = agora + 86400000;
  assert.equal(seletor({ nivel: 154, agora: amanha, requisitos }).id, mapaDiario(154, amanha, mapas).id);
});
