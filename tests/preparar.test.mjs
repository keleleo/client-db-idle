import test from 'node:test';
import assert from 'node:assert/strict';
import { preparar } from '../src/preparar.mjs';

test('preparação desativa só captura nativa, mantém cura e revive, não assume outra aba', async () => {
  const calls = [];
  const helper = { autoCatch: true, autoCatchSpirit: true, potionId: 'pot-m', reviveId: 'rev-s', potionThreshold: 60 };
  const api = { request: async (...args) => {
    calls.push(args);
    if (args[0] === '/player') return { player: { autoHelper: helper, inventory: [{ id: 'cap-media', qty: 8 }], box: new Array(1000) } };
    return {};
  } };
  const data = await preparar(api);
  assert.deepEqual(calls.map(c => c[0]), ['/auth/me', '/player', '/autohelper']);
  assert.deepEqual(calls[2], ['/autohelper', 'PUT', { ...helper, autoCatch: false, autoCatchSpirit: false }]);
  assert.deepEqual(Object.keys(data), ['inventory', 'perfil']);
});

test('assume sessão apenas por opção explícita; não escreve configuração já correta', async () => {
  const calls = [];
  const api = { request: async (...args) => {
    calls.push(args);
    return args[0] === '/player' ? { player: { autoHelper: { autoCatch: false, autoCatchSpirit: false }, inventory: [] } } : {};
  } };
  await preparar(api, { assumir: true });
  assert.deepEqual(calls.map(c => c[0]), ['/auth/me', '/session/claim', '/player']);
});

test('configuração desconhecida bloqueia inicialização em vez de arriscar capturas fora do filtro', async () => {
  const api = { request: async path => path === '/player' ? { player: { inventory: [] } } : {} };
  await assert.rejects(preparar(api), /não reconhecida/);
});
