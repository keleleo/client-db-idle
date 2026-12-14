import test from 'node:test';
import assert from 'node:assert/strict';
import { Captura } from '../src/captura.mjs';
import { formatarStatus, formatarLancamento, formatarResultado } from '../src/logs.mjs';
import { preparar } from '../src/preparar.mjs';

test('status legível inclui níveis da conta e personagem, estoque, capturas e memória', () => {
  const text = formatarStatus({
    conectado: true, cacada: true, automatico: true, timeCaido: false,
    contaNome: 'Minha conta', contaNivel: 158,
    personagemAtual: { nome: 'Raditz', nivel: 175 }, mapa: 'h03',
    capsula: 'cap-grande', estoque: 125, enviados: 10, capturados: 2, falhas: 8, pendente: false
  }, { ramMB: 71, mapaNome: 'Kuririn' });
  for (const expected of ['[STATUS]', 'Minha conta Lv.158', 'Raditz Lv.175', 'Kuririn', 'Grande: 125', 'capturados: 2', 'RAM: 71 MB']) assert.ok(text.includes(expected), expected);
  assert.ok(!text.includes('"conectado"'), 'não despeja JSON no terminal');
  assert.equal(text.split('\n').length, 1);
});

test('sem personagem ativo não exibe um guerreiro incorreto', () => {
  const text = formatarStatus({ contaNome: 'A', conectado: true, cacada: true, automatico: false, timeCaido: true, capsula: 'cap-media' });
  assert.match(text, /Ativo: nenhum/);
  assert.match(text, /Lv\.\?/);
  assert.match(text, /time caído/);
});

test('perfis são extraídos sem reter box e atualizados pelos ticks, incluindo troca do ativo', async () => {
  const data = await preparar({ request: async path => path === '/player' ? { player: {
    trainer: { name: 'Conta A' }, accountLevel: 100, activeWarriorId: 'w1',
    autoHelper: { autoCatch: false, autoCatchSpirit: false }, inventory: [],
    box: [{ id: 'w1', name: 'Raditz', level: 90, kis: { segredo: 'não reter' } }]
  } } : {} });
  assert.deepEqual(data.perfil, { contaNome: 'Conta A', contaNivel: 100, personagemAtual: { id: 'w1', nome: 'Raditz', nivel: 90 } });
  const state = new Captura({ mapId: 'h03', now: () => 100000 });
  state.perfil(data.perfil);
  const tick = (team, delta = {}) => ({ snapshot: { mapId: 'h03', serverNow: 100000, enemies: [], team }, delta, events: [], downMsLeft: null });
  state.tick(tick([{ id: 'w1', name: 'Raditz', level: 91, active: true }], { accountLevel: 101 }));
  assert.equal(state.status().contaNivel, 101);
  assert.deepEqual(state.status().personagemAtual, { id: 'w1', nome: 'Raditz', nivel: 91 });
  state.tick(tick([{ id: 'w1', name: 'Raditz', level: 91, active: false }, { id: 'w2', name: 'Goku', level: 258, active: true }]));
  assert.equal(state.status().personagemAtual.nome, 'Goku');
  assert.equal(state.status().personagemAtual.nivel, 258);
  state.tick(tick([{ id: 'w2', active: false }]));
  assert.equal(state.status().personagemAtual, null);
});

test('logs de captura distinguem Spirit + Boss e incluem cápsula, resultado e raridade confirmada', () => {
  const alvo = { id: 'e_123', name: 'Kuririn', spirit: true, isBoss: true, level: 120 };
  const launch = formatarLancamento(alvo, 'cap-grande');
  assert.match(launch, /LANÇANDO.*Spirit \+ Boss.*Lv\.120.*Grande.*e_123/);
  assert.ok(!launch.includes('Raridade'), 'não prevê raridade antes da captura');
  const captured = formatarResultado({ kind: 'captured', warrior: { quality: 'legendary' } }, alvo, 'cap-grande', 200);
  assert.match(captured, /CAPTURADO.*Lendária.*200 ms.*e_123/);
  assert.match(formatarResultado({ kind: 'captureFail' }, alvo, 'cap-media', 300), /ESCAPOU.*Média.*300 ms/);
});

test('eventos reais da captura usam o novo formato, sem log de status a cada tick', () => {
  const logs = [];
  const state = new Captura({ mapId: 'h03', capSpirit: true, now: () => 100000, onLog: line => logs.push(line) });
  state.connected = state.started = true;
  const packet = { snapshot: { mapId: 'h03', serverNow: 100000, enemies: [
    { id: 'e1', speciesId: 'kuririn', name: 'Kuririn', level: 120, spirit: true, isBoss: false, alive: false, downedUntil: 130000 }
  ] }, events: [], downMsLeft: null };
  state.tick(packet);
  state.pump((body, ack) => ack(null, { ok: true }));
  state.tick({ ...packet, events: [{ kind: 'captured', enemyId: 'e1', warrior: { quality: 'mythic' } }] });
  state.tick(packet);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /CAPTURADO.*Mítica/);
});
