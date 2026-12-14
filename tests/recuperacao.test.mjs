import test from 'node:test';
import assert from 'node:assert/strict';
import { recuperarEquipe } from '../src/recuperacao.mjs';
import { Api } from '../src/sessao.mjs';

const helper = { autoCatch: false, autoCatchSpirit: false, potionId: 'none', potionThreshold: 60, reviveId: 'rev-s' };

for (const [estoque, zeni, esperado] of [[0, 999999, 100], [75, 999999, 25], [120, 999999, 0], [0, 550, 2], [0, 199, 0]]) {
  test(`reposição: estoque ${estoque}, saldo ${zeni}, compra ${esperado}`, async () => {
    const calls = [];
    const player = { zeni, inventory: [{ id: 'pot-m', qty: estoque }], autoHelper: helper };
    const api = { async request(...args) { calls.push(args); return { player }; } };
    assert.equal(await recuperarEquipe(api), player);
    assert.deepEqual(calls[0], ['/medic/heal', 'POST', {}]);
    assert.deepEqual(calls.filter(c => c[0] === '/shop/buy'), esperado ? [['/shop/buy', 'POST', { defId: 'pot-m', qty: esperado }]] : []);
    assert.deepEqual(calls.find(c => c[0] === '/autohelper'), ['/autohelper', 'PUT', { ...helper, potionId: 'pot-m' }]);
  });
}

test('falha no médico impede compra e cancelamento impede próximos pedidos', async () => {
  const calls = [];
  await assert.rejects(recuperarEquipe({ async request(path) { calls.push(path); throw new Error('offline'); } }), /offline/);
  assert.deepEqual(calls, ['/medic/heal']);
  await assert.rejects(recuperarEquipe({ request() { assert.fail(); } }, { ativo: () => false }), /cancelada/);
});

test('API permite POST do médico e da loja e preserva o corpo da compra', async () => {
  const calls = [];
  const api = new Api({ cookie: 'session=test' }, { fetcher: async (url, opts) => {
    calls.push([url, opts.method, JSON.parse(opts.body)]);
    return new Response(JSON.stringify({ player: {} }), { status: 200 });
  } });
  await api.request('/medic/heal', 'POST', {});
  await api.request('/shop/buy', 'POST', { defId: 'pot-m', qty: 100 });
  assert.equal(calls[0][1], 'POST');
  assert.deepEqual(calls[1].slice(1), ['POST', { defId: 'pot-m', qty: 100 }]);
  await assert.rejects(api.request('/shop/buy', 'GET'), /não permitido/);
});
