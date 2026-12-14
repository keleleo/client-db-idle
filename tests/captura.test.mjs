import test from 'node:test';
import assert from 'node:assert/strict';
import { Captura, decodeTick } from '../src/captura.mjs';
import { Api, normalizeSession } from '../src/sessao.mjs';

const enemy = (id, extra = {}) => ({ id, speciesId: 'kuririn', name: 'Kuririn', alive: false, spirit: false, isBoss: false, downedUntil: 130000, ...extra });
const packet = (enemies, extra = {}) => ({ snapshot: { mapId: 'h03', serverNow: 100000, enemies }, events: [], downMsLeft: null, ...extra });
function env(automatico = true) {
  let clock = 100000;
  const state = new Captura({ mapId: 'h03', automatico, capBoss: true, capSpirit: true, now: () => clock });
  state.connected = state.started = true;
  const sends = [];
  const send = (body, ack) => sends.push({ body, ack });
  return { state, sends, send, advance(ms) { clock += ms; } };
}

test('Spirit/Boss com o mesmo nome: usa IDs, não captura normais/vivos/expirados', () => {
  const { state, sends, send } = env();
  state.tick(packet([
    enemy('normal'), enemy('spirit', { spirit: true }), enemy('boss', { isBoss: true }),
    enemy('vivo', { alive: true, spirit: true }), enemy('velho', { spirit: true, downedUntil: 99999 }),
    enemy('incerto', { spirit: 'true', isBoss: 1 })
  ]));
  state.pump(send);
  assert.deepEqual(sends[0].body, { enemyId: 'spirit', capsuleId: 'cap-grande' });
  state.pump(send);
  assert.equal(sends.length, 1);
});

test('pacotes compactos preservam flags; IDs desconhecidos são ignorados; ausentes são removidos', () => {
  const { state } = env();
  state.tick(packet([enemy('x', { alive: true, spirit: true })]));
  state.tick(packet([{ id: 'x', alive: false, downedUntil: 130000 }, { id: 'desconhecido', alive: false, downedUntil: 130000 }]));
  assert.equal(state.eligible().length, 1);
  assert.equal(state.enemies.size, 1);
  state.tick(packet([]));
  assert.equal(state.enemies.size, 0);
});

test('buffers, ArrayBuffer e objetos são decodificados; mapa diferente não altera estado', () => {
  const { state } = env();
  const p = packet([enemy('x', { spirit: true })]);
  const b = Buffer.from(JSON.stringify(p));
  assert.deepEqual(decodeTick(b), p);
  assert.deepEqual(decodeTick(Uint8Array.from(b).buffer), p);
  state.tick(b);
  assert.equal(state.enemies.size, 1);
  state.tick({ ...p, snapshot: { ...p.snapshot, mapId: 'outro', enemies: [] } });
  assert.equal(state.enemies.size, 1);
  assert.throws(() => state.tick(packet(null)));
});

test('ACK não conta como sucesso; evento confirma; não repete mesmo após queda', () => {
  const a = env();
  a.state.tick(packet([enemy('x', { spirit: true })]));
  a.state.pump(a.send);
  a.sends[0].ack(null, { ok: true });
  assert.equal(a.state.stats.capturados, 0);
  assert.notEqual(a.state.pending, null);
  a.state.tick(packet([enemy('x', { spirit: true })], { events: [{ kind: 'captured', enemyId: 'x' }] }));
  assert.equal(a.state.stats.capturados, 1);
  a.state.disconnect();
  a.state.connected = a.state.started = true;
  a.advance(1400);
  a.state.tick(packet([enemy('x', { spirit: true })]));
  a.state.pump(a.send);
  assert.equal(a.sends.length, 1);
});

test('evento pode chegar antes do ACK; ACK tardio não pausa indevidamente', () => {
  const a = env();
  a.state.tick(packet([enemy('x', { isBoss: true })]));
  a.state.pump(a.send);
  a.state.tick(packet([], { events: [{ kind: 'captureFail', enemyId: 'x' }] }));
  a.sends[0].ack(new Error('tardio'));
  assert.equal(a.state.automatico, true);
  assert.equal(a.state.stats.falhas, 1);
});

test('observação, time caído, estoque zero e snapshot antigo bloqueiam gasto', () => {
  for (const mode of ['observacao', 'caido', 'sem-estoque', 'antigo']) {
    const a = env(mode !== 'observacao');
    a.state.tick(packet([enemy('x', { isBoss: true })], { downMsLeft: mode === 'caido' ? 3000 : null }));
    if (mode === 'sem-estoque') a.state.inventory([]);
    if (mode === 'antigo') a.advance(3000);
    a.state.pump(a.send);
    assert.equal(a.sends.length, 0, mode);
  }
});

test('erro ACK ou timeout pausa captura; tentativa não é repetida', () => {
  for (const mode of ['recusado', 'ack-timeout', 'resultado-timeout']) {
    const a = env();
    a.state.tick(packet([enemy('x', { spirit: true })]));
    a.state.pump(a.send);
    if (mode === 'recusado') a.sends[0].ack(null, { ok: false, error: 'SEM_CAPSULA' });
    if (mode === 'ack-timeout') a.sends[0].ack(new Error('timeout'));
    if (mode === 'resultado-timeout') { a.advance(13000); a.state.pump(a.send); }
    assert.equal(a.state.automatico, false);
    a.state.resume();
    a.state.tick(packet([enemy('x', { spirit: true })]));
    a.state.pump(a.send);
    assert.equal(a.sends.length, 1);
  }
});

test('estoque atualizado por delta e histórico de tentativas limitado por prazo', () => {
  const a = env();
  a.state.tick(packet([enemy('x', { spirit: true })], { delta: { inventory: [{ id: 'cap-grande', qty: 8 }] } }));
  assert.equal(a.state.stock, 8);
  a.state.pump(a.send);
  a.advance(100000);
  a.state.tick(packet([], { snapshot: { mapId: 'h03', serverNow: 200000, enemies: [] } }));
  assert.equal(a.state.attempts.size, 0);
});

test('recusa por falta de cápsula zera estoque sem pausar nem registrar tentativa', () => {
  const a = env();
  const logs = [];
  a.state.onLog = message => logs.push(message);
  a.state.reporCapsulas = true;
  a.state.inventory([{ id: 'cap-grande', qty: 40 }]);
  a.state.tick(packet([enemy('x', { spirit: true })]));
  a.state.pump(a.send);
  a.sends[0].ack(null, { ok: false, error: 'Você não tem essa cápsula.' });
  assert.equal(a.state.automatico, true);
  assert.equal(a.state.stock, 0);
  assert.equal(a.state.pending, null);
  a.state.inventory([{ id: 'cap-grande', qty: 40 }]);
  assert.equal(a.state.stock, 0, 'estoque persistido antigo não desfaz a recusa');
  assert.equal(a.state.attempts.size, 0);
  assert.deepEqual(logs, []);
});

test('falha de captura atualiza contador sem log', () => {
  const a = env();
  const logs = [];
  a.state.onLog = message => logs.push(message);
  a.state.tick(packet([enemy('x', { spirit: true })]));
  a.state.pump(a.send);
  a.state.tick(packet([], { events: [{ kind: 'captureFail', enemyId: 'x' }] }));
  assert.equal(a.state.stats.falhas, 1);
  assert.deepEqual(logs, []);
});

test('sessão rejeita quebras de linha e API fixa origem/método; atualiza cookie só em memória', async () => {
  assert.throws(() => normalizeSession({ cookie: 'x=y\r\nHost: outro' }));
  assert.throws(() => normalizeSession({}));
  let requested;
  const api = new Api({ cookie: 'session=fake', tabId: 'tab-test' }, {
    fetcher: async (...args) => {
      requested = args;
      return { ok: true, status: 200, json: async () => ({ email: 'test' }), headers: { getSetCookie: () => ['session=rotated; HttpOnly; Secure'] } };
    }
  });
  await api.request('/auth/me');
  assert.equal(requested[0], 'https://dragonballidle.online/auth/me');
  assert.equal(requested[1].redirect, 'error');
  assert.equal(api.session.cookie, 'session=rotated');
  await assert.rejects(api.request('https://outro.test'), /não permitido/);
  await assert.rejects(api.request('/autohelper', 'POST', {}), /não permitido/);
});
