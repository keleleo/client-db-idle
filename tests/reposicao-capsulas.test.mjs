import test from 'node:test';
import assert from 'node:assert/strict';
import { Captura } from '../src/captura.mjs';
import { criarReposicaoCapsulas } from '../src/reposicao-capsulas.mjs';

function ambiente({ estoque = 0, comprar = async () => {}, consultar } = {}) {
  const state = new Captura({ mapId: 'h03', capsuleId: 'cap-media', capSpirit: true });
  state.stock = 0;
  let clock = 100000, disponivel = true;
  const calls = [], logs = [];
  const api = { async request(path, method, body) {
    calls.push([path, method, body]);
    if (path === '/shop/buy') { await comprar(); estoque += body.qty; return {}; }
    if (consultar) await consultar();
    return { player: { inventory: [{ id: 'cap-media', qty: estoque }] } };
  } };
  const worker = criarReposicaoCapsulas({ api, state, now: () => clock, disponivel: () => disponivel, onLog: m => logs.push(m) });
  return { state, worker, calls, logs, esgotar: () => { estoque = 0; state.stock = 0; }, avancar: () => { clock += 60000; }, suspender: () => { disponivel = false; } };
}

test('repõe a cápsula escolhida em lote de 500 e confirma o estoque', async () => {
  const env = ambiente();
  await env.worker.verificar();
  assert.deepEqual(env.calls[1], ['/shop/buy', 'POST', { defId: 'cap-media', qty: 500 }]);
  assert.equal(env.state.stock, 500);
  await env.worker.verificar();
  assert.equal(env.calls.length, 3);
});

test('não compra com captura pausada, captura pendente, estoque ou operação indisponível', async () => {
  for (const alterar of [e => e.state.pause('pausa'), e => e.state.pending = {}, e => e.state.stock = 10, e => e.suspender()]) {
    const env = ambiente(); alterar(env);
    await env.worker.verificar();
    assert.equal(env.calls.length, 0);
  }
});

test('consulta persistida evita compra quando já existe estoque', async () => {
  const env = ambiente({ estoque: 20 });
  await env.worker.verificar();
  assert.equal(env.state.stock, 20);
  assert.equal(env.calls.length, 1);
});

test('compra novamente após esgotar cada lote, sem limite de compras e sem espera após sucesso', async () => {
  const env = ambiente();
  for (let i = 0; i < 5; i++) {
    env.esgotar();
    await env.worker.verificar();
    assert.equal(env.state.stock, 500);
    await env.worker.verificar();
  }
  assert.equal(env.calls.filter(c => c[0] === '/shop/buy').length, 5);
});

test('recusa de captura prevalece sobre estoque persistido antigo e libera reposição', async () => {
  const env = ambiente({ estoque: 10 });
  env.state.capsulaEsgotada = 'cap-media';
  await env.worker.verificar();
  assert.equal(env.calls.filter(c => c[0] === '/shop/buy').length, 1);
  assert.equal(env.state.capsulaEsgotada, null);
  assert.equal(env.state.stock, 510);
});

test('recusa da loja mantém captura ativa e limita frequência de novas tentativas', async () => {
  const env = ambiente({ comprar: async () => { throw new Error('Saldo insuficiente'); } });
  await env.worker.verificar();
  assert.equal(env.state.automatico, true);
  await env.worker.verificar();
  assert.equal(env.calls.length, 2);
  env.avancar();
  await env.worker.verificar();
  assert.equal(env.calls.length, 4);
});

test('não duplica compras concorrentes e cancela se pausar ou trocar cápsula durante consulta', async () => {
  for (const alterar of [e => e.state.pause('pausa'), e => e.state.capsuleId = 'cap-grande']) {
    let liberar;
    const env = ambiente({ consultar: () => new Promise(r => { liberar = r; }) });
    const primeira = env.worker.verificar();
    assert.equal(env.worker.verificar(), primeira);
    alterar(env); liberar();
    await primeira;
    assert.equal(env.calls.length, 1);
  }
});
