import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { conectar } from '../src/conexao.mjs';
import { Captura } from '../src/captura.mjs';

test('troca esferas, level e mapa fixo preservando captura', async t => {
  const incoming = new EventEmitter();
  const starts = [];
  const socket = {
    connected: false, io: new EventEmitter(),
    on: (...args) => incoming.on(...args), timeout() { return this; },
    emit(event, ...args) {
      if (event === 'hunt:start') { starts.push(args[0]); args.at(-1)(null, { ok: true }); }
    },
    connect() { this.connected = true; incoming.emit('connect'); },
    disconnect() { this.connected = false; incoming.emit('disconnect'); }
  };
  const client = conectar({ origin: 'http://teste.local', mapId: 'h03', capSpirit: true, socketFactory: () => socket });
  t.after(() => client.stop());
  client.start();
  await client.configurarFarm({ selector: () => ({ id: 'h04' }) });
  assert.equal(client.state.farmEsferas, true);
  await client.configurarFarm({ selector: () => ({ id: 'h05' }), level: true });
  assert.equal(client.state.farmEsferas, false);
  assert.equal(client.state.lastMap, true);
  await client.configurarFarm({ id: 'h03' });
  assert.equal(client.state.farmEsferas, false);
  assert.equal(client.state.lastMap, false);
  assert.equal(client.state.capSpirit, true);
  assert.equal(client.state.automatico, true);
  assert.deepEqual(starts, ['h03', 'h04', 'h05', 'h03']);
});

test('regra all permite capturar inimigos comuns também', () => {
  const state = new Captura({ mapId: 'h03', capBoss: true, capSpirit: true, now: () => 100000 });
  state.capAll = true;
  state.tick({ snapshot: { mapId: 'h03', serverNow: 100000, enemies: [
    { id: 'normal', speciesId: 'kuririn', spirit: false, isBoss: false, alive: false, downedUntil: 130000 }
  ] } });
  assert.equal(state.eligible().length, 1);
  state.capAll = false;
  assert.equal(state.eligible().length, 0);
});
