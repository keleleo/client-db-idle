import test from 'node:test';
import assert from 'node:assert/strict';
import { carregarPersonagens, executarEquipe } from '../src/equipe.mjs';
import { Api } from '../src/sessao.mjs';

function ambiente() {
  const calls = [], logs = [], atualizados = [];
  const player = { team: ['g1'], activeWarriorId: 'g1' };
  const paginas = [[{ id: 'g1', name: 'Goku', level: 10 }], [{ id: 'v1', name: 'Vegeta', level: 20 }, { id: 'g2', name: 'Goku', level: 1 }]];
  const api = { async request(path, method = 'GET', data) {
    calls.push({ path, method, data });
    if (path === '/player') return { player };
    if (path.startsWith('/box?')) return { pages: 2, warriors: paginas[Number(path.split('=').at(-1)) - 1] };
    return { player };
  } };
  return { api, calls, logs, atualizados, options: { onLog: s => logs.push(s), atualizar: p => atualizados.push(p) } };
}

test('listas percorrem toda a box e identificam equipe e principal', async () => {
  const env = ambiente();
  await executarEquipe(env.api, 'ls-t', '', env.options);
  assert.equal(env.logs.filter(s => s.startsWith('[PERSONAGEM]')).length, 1);
  assert.match(env.logs.at(-1), /g1.*Goku.*principal/);
  env.logs.length = 0;
  await executarEquipe(env.api, 'ls-p', '', env.options);
  assert.equal(env.logs.filter(s => s.startsWith('[PERSONAGEM]')).length, 3);
  assert.equal(env.calls.some(c => c.method !== 'GET'), false);
});

test('ls-p mostra raridade traduzida e informa quando não está disponível', async () => {
  const logs = [];
  const api = { async request(path) {
    if (path === '/player') return { player: { team: [] } };
    return { pages: 1, warriors: [
      { id: 'g1', name: 'Goku', quality: 'legendary' },
      { id: 'v1', name: 'Vegeta', quality: 'mythic' },
      { id: 'g2', name: 'Gohan' }
    ] };
  } };
  await executarEquipe(api, 'ls-p', '', { onLog: m => logs.push(m) });
  assert.match(logs[1], /Goku.*Raridade: Lendária/);
  assert.match(logs[2], /Vegeta.*Raridade: Mítica/);
  assert.match(logs[3], /Gohan.*Raridade: desconhecida/);
});

test('equipar, desequipar e selecionar usam o ID correto e atualizam o estado', async () => {
  for (const [comando, rota, alvo, id] of [['e-q', 'add', 'vegeta', 'v1'], ['u-q', 'remove', 'g1', 'g1'], ['s-p', 'active', 'g2', 'g2']]) {
    const env = ambiente();
    await executarEquipe(env.api, comando, alvo, env.options);
    assert.deepEqual(env.calls.at(-1), { path: `/team/${rota}`, method: 'POST', data: { warriorId: id } });
    assert.equal(env.atualizados.length, 1);
  }
});

test('nomes duplicados, inexistentes e argumentos ausentes não alteram a equipe', async () => {
  const env = ambiente();
  for (const alvo of ['Goku', 'Piccolo', '']) await assert.rejects(executarEquipe(env.api, 'e-q', alvo, env.options));
  assert.equal(env.calls.some(c => c.method === 'POST'), false);
});

test('paginação inválida ou repetida é rejeitada', async () => {
  await assert.rejects(carregarPersonagens({ request: async () => ({ pages: 2, warriors: [{ id: 'igual' }] }) }), /repetido/);
  await assert.rejects(carregarPersonagens({ request: async () => ({ pages: -1, warriors: [] }) }), /Paginação/);
});

test('API permite somente as três ações de equipe por POST', async () => {
  const calls = [];
  const api = new Api({ cookie: 'session=test' }, { fetcher: async (url, options) => {
    calls.push([url, options]);
    return new Response(JSON.stringify({ player: {} }));
  } });
  for (const rota of ['add', 'remove', 'active']) await api.request(`/team/${rota}`, 'POST', { warriorId: 'g1' });
  await assert.rejects(api.request('/team/add'), /não permitido/);
  await assert.rejects(api.request('/team/delete', 'POST'), /não permitido/);
  assert.equal(calls.length, 3);
});

test('encerramento durante consulta impede alteração posterior da equipe', async () => {
  const env = ambiente();
  await assert.rejects(executarEquipe(env.api, 'e-q', 'v1', { ...env.options, ativo: () => false }), /encerrado/);
  assert.equal(env.calls.some(c => c.method === 'POST'), false);
});
