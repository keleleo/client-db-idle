import test from 'node:test';
import assert from 'node:assert/strict';
import { criarColeta, pendentesSaga } from '../src/recompensas.mjs';
import { lerOpcoes } from '../src/opcoes.mjs';
import { Api } from '../src/sessao.mjs';
import referencia from '../data/saga-referencia.json' with { type: 'json' };

const inicio = Date.parse('2026-11-28T02:59:59Z');
const estado = (extra = {}) => ({ pontos: 1000, resgFree: 0, resgPremium: 0, premium: false, ...extra });
function ambiente({ player = {}, dto = { sagaId: 'saga-1', estado: estado() } } = {}) {
  let clock = inicio;
  const calls = [];
  const logs = [];
  const api = { async request(path, method, body) {
    calls.push({ path, method, body });
    if (path === '/health/live') return { agora: clock };
    if (path === '/player') return { player };
    if (path === '/saga') return dto;
    if (path === '/daily/claim') { player.dailyClaimedAt = clock; return { player }; }
    if (path === '/saga/resgatar') {
      const alvo = body.sagaId === dto.sagaId ? dto.estado : dto.anterior.estado;
      alvo[body.trilha === 'free' ? 'resgFree' : 'resgPremium'] |= 1 << (body.nivel - 1);
      return { player: { sagaResgate: { resgatados: [body] } } };
    }
    assert.fail(path);
  } };
  const coleta = criarColeta({ api, now: () => clock, onLog: m => logs.push(m) });
  return { coleta, calls, logs, api, avancar: ms => { clock += ms; } };
}

test('diária respeita VIP, dia de Brasília e não repete recompensas coletadas', async () => {
  const a = ambiente({ player: { vipUntil: inicio + 86400000, dailyClaimedAt: inicio - 1000 } });
  await a.coleta.verificar();
  assert.equal(a.calls.filter(c => c.path === '/daily/claim').length, 0);
  a.avancar(60000); // passou da meia-noite de Brasília
  await a.coleta.verificar();
  assert.equal(a.calls.filter(c => c.path === '/daily/claim').length, 1);
  a.avancar(60000);
  await a.coleta.verificar();
  assert.equal(a.calls.filter(c => c.path === '/daily/claim').length, 1);
  for (const vipUntil of [undefined, inicio - 1]) {
    const b = ambiente({ player: { vipUntil } });
    await b.coleta.verificar();
    assert.ok(!b.calls.some(c => c.path === '/daily/claim'));
  }
});

test('Saga coleta apenas níveis atingidos e trilhas adquiridas, inclusive nível 30', () => {
  assert.deepEqual(pendentesSaga(estado()), [{ nivel: 1, trilha: 'free' }]);
  assert.deepEqual(pendentesSaga(estado({ premium: true, resgFree: 1 })), [{ nivel: 1, trilha: 'premium' }]);
  const ultimos = pendentesSaga(estado({ pontos: 40000, premium: true, resgFree: (1 << 29) - 1, resgPremium: (1 << 29) - 1 }));
  assert.deepEqual(ultimos, [{ nivel: 30, trilha: 'free' }, { nivel: 30, trilha: 'premium' }]);
  assert.throws(() => pendentesSaga({ pontos: 1000 }), /incompatível/);
});

test('Saga anterior é resgatada mesmo durante prévia da próxima; não compra premium', async () => {
  const a = ambiente({ dto: { sagaId: 'saga-2', previa: true, estado: estado(), anterior: { sagaId: 'saga-1', estado: estado({ premium: true }) } } });
  await a.coleta.verificar();
  const resgates = a.calls.filter(c => c.method === 'POST');
  assert.equal(resgates.length, 2);
  assert.ok(resgates.every(c => c.path === '/saga/resgatar' && c.body.sagaId === 'saga-1'));
  a.avancar(60000);
  await a.coleta.verificar();
  assert.equal(a.calls.filter(c => c.method === 'POST').length, 2);
});

test('bilhetes escolhem sempre a primeira raça e demais prêmios continuam automáticos', async () => {
  const a = ambiente({ dto: { sagaId: 'saga-1', estado: estado({ pontos: 30000, premium: true }) } });
  await a.coleta.verificar();
  const resgates = a.calls.filter(c => c.path === '/saga/resgatar');
  assert.equal(resgates.length, 60);
  for (const { body } of resgates) {
    const bilhete = referencia.sagas[0].bilhetes.some(b => b.nivel === body.nivel && b.trilha === body.trilha);
    assert.equal(body.raca, bilhete ? 'earthling' : undefined);
  }
  assert.ok(!a.logs.some(m => m.includes('aguardando escolha')));
  a.avancar(60000);
  await a.coleta.verificar();
  assert.equal(a.calls.filter(c => c.path === '/saga/resgatar').length, 60);
  assert.throws(() => lerOpcoes(['--saga-raca', 'android']), /Opção inválida/);
});

test('não sobrepõe consultas, respeita suspensão e parada durante requisição', async () => {
  let liberar;
  let quantidade = 0;
  let disponivel = false;
  const a = criarColeta({
    disponivel: () => disponivel,
    api: { request() { quantidade++; return new Promise(r => { liberar = r; }); } }
  });
  a.verificar();
  assert.equal(quantidade, 0);
  disponivel = true;
  const tarefa = a.verificar();
  a.verificar();
  assert.equal(quantidade, 1);
  a.parar();
  liberar({ agora: inicio });
  await tarefa;
  a.verificar();
  assert.equal(quantidade, 1);
});

test('falha na diária não impede Saga e resultado incerto é consultado antes de nova tentativa', async () => {
  const a = ambiente({ player: { vipUntil: inicio + 86400000 } });
  a.avancar(2000); // mantém as duas consultas no mesmo dia de Brasília
  const request = a.api.request;
  a.api.request = async (...args) => {
    const result = await request(...args);
    if (args[0] === '/daily/claim') throw new Error('timeout após resgate');
    return result;
  };
  await a.coleta.verificar();
  assert.ok(a.calls.some(c => c.path === '/saga/resgatar'));
  a.avancar(60000);
  await a.coleta.verificar();
  assert.equal(a.calls.filter(c => c.path === '/daily/claim').length, 1);
});

test('API permite somente os novos endpoints e métodos de coleta', async () => {
  const calls = [];
  const api = new Api({ cookie: 'session=test' }, { fetcher: async (url, opts) => {
    calls.push([url, opts.method]);
    return { ok: true, status: 200, json: async () => ({}), headers: {} };
  } });
  await api.request('/saga');
  await api.request('/saga/resgatar', 'POST', {});
  await api.request('/daily/claim', 'POST', {});
  assert.equal(calls.length, 3);
  await assert.rejects(api.request('/saga/resgatar'), /não permitido/);
  await assert.rejects(api.request('/saga/comprar', 'POST', {}), /não permitido/);
});
