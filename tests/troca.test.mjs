import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { montarPacote, conferirOferta, carregarPacote, criarTransferencia, RESERVA_ZENI } from '../src/troca.mjs';
import { Api } from '../src/sessao.mjs';

const copia = value => structuredClone(value);
const vazio = () => ({ zeni: 0, coins: 0, items: [], warriors: [] });
const playerBase = () => ({
  trainer: { name: 'Origem' }, zeni: 2_500_000, dragonCoins: 50, activeWarriorId: 'ativo',
  team: ['ativo', 'suporte'], accountLevel: 158, box: [], inventory: [], itensTrancados: []
});
const mesa = pacote => ({ zeni: pacote.zeni, coins: pacote.coins, items: copia(pacote.items), warriors: pacote.warriorIds.map(id => ({ id })) });
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn) {
  for (let i = 0; i < 500; i++) { if (fn()) return; await wait(2); }
  throw new Error('Condição não atingida.');
}

test('pacote preserva cápsulas, cura/revive, itens trancados, equipe e moedas; inclui personagens livres', () => {
  const player = playerBase();
  player.itensTrancados = ['material-trancado'];
  player.inventory = ['cap-grande', 'cap-remove-aura', 'pot-s', 'pot-l', 'rev-m', 'senzu', 'material-trancado', 'db-1'].map(id => ({ id, qty: 10 }));
  player.inventory.push({ id: 'nova-capsula', kind: 'capsule', qty: 1 }, { id: 'nova-cura', name: 'Poção de Vida', qty: 2 });
  const warriors = ['ativo', 'suporte', 'livre', 'trancado', 'vinculado'].map(id => ({ id, locked: id === 'trancado', vinculado: id === 'vinculado' }));
  const pacote = montarPacote(player, warriors);
  assert.deepEqual(pacote, { zeni: 0, coins: 0, items: [{ defId: 'db-1', qty: 10 }], warriorIds: ['livre'] });
  assert.equal(conferirOferta(mesa(pacote), pacote), true);
  assert.equal(conferirOferta({ ...mesa(pacote), coins: 49 }, pacote), false);
  assert.equal(conferirOferta({ ...mesa(pacote), items: [{ defId: 'cap-grande', qty: 10 }] }, pacote), false);
});

test('limita seis tipos de itens/personagens e nunca envia zeni quando saldo está na reserva ou abaixo', () => {
  const player = playerBase();
  player.inventory = Array.from({ length: 8 }, (_, i) => ({ id: `item-${i}`, qty: i + 1 }));
  const pacote = montarPacote(player, [{ id: 'livre' }]);
  assert.equal(pacote.items.length, 6);
  assert.deepEqual(pacote.warriorIds, []);
  for (const zeni of [0, 999999, 1000000]) assert.equal(montarPacote({ ...player, zeni }, [], { dinheiro: true }).zeni, 0);
  for (const zeni of [NaN, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) assert.throws(() => montarPacote({ ...player, zeni }), /Saldo/);
  assert.throws(() => montarPacote({ ...player, team: [{}] }), /equipe/);
});

test('carrega páginas da box e filtra vinculados mesmo quando o servidor os lista', async () => {
  const requests = [];
  const api = { async request(path) {
    requests.push(path);
    if (path === '/player') return { player: playerBase() };
    return { pages: 2, warriors: path.endsWith('=1') ? [{ id: 'bound', vinculado: true }] : [{ id: 'livre' }] };
  } };
  const { pacote } = await carregarPacote(api);
  assert.deepEqual(pacote.warriorIds, ['livre']);
  assert.deepEqual(requests, ['/player', '/box?excludeTeam=true&excludeLocked=true&page=1', '/box?excludeTeam=true&excludeLocked=true&page=2']);
});

test('API permite consultas de box com página positiva e somente filtros conhecidos', async () => {
  const paths = [];
  const api = new Api({ cookie: 'session=test' }, { fetcher: async url => {
    paths.push(url); return new Response(JSON.stringify({ warriors: [], pages: 0 }));
  } });
  await api.request('/box?excludeTeam=true&excludeLocked=true&page=1');
  await api.request('/box?page=1');
  for (const path of ['/box?page=0', '/box?excludeTeam=true&excludeLocked=true&page=0', '/box?excludeTeam=true&excludeLocked=true&page=1&x=1', 'https://outro/box']) {
    await assert.rejects(api.request(path), /não permitido/);
  }
  await assert.rejects(api.request('/box?excludeTeam=true&excludeLocked=true&page=1', 'POST'), /não permitido/);
  assert.equal(paths.length, 2);
});

class SocketTeste extends EventEmitter {
  connected = true;
  calls = [];
  timeout() { return this; }
  emit(evento, corpo, ack) {
    this.calls.push([evento, copia(corpo)]);
    Promise.resolve().then(() => this.handle(evento, corpo)).then(result => ack?.(null, result), () => ack?.(new Error('timeout')));
    return this;
  }
  receber(evento, corpo) { return super.emit(evento, corpo); }
}

function ambiente(t, options = {}) {
  const socket = new SocketTeste();
  const player = playerBase();
  player.inventory = Array.from({ length: options.itens ?? 1 }, (_, i) => ({ id: `item-${i}`, qty: 2 }));
  player.inventory.push({ id: 'cap-grande', qty: 100 }, { id: 'rev-l', qty: 10 });
  let warriors = Array.from({ length: options.warriors ?? 0 }, (_, i) => ({ id: `livre-${i}` }));
  let janela = null;
  let convites = 0;
  let suspensoes = 0;
  let retomadas = 0;
  const ofertas = [];
  const logs = [];
  const api = { async request(path) {
    if (path === '/player') return { player: copia(player) };
    assert.match(path, /^\/box\?excludeTeam=true&excludeLocked=true&page=1$/);
    return { pages: 1, warriors: copia(warriors) };
  } };
  socket.handle = async (evento, corpo) => {
    if (options.handle) {
      const custom = await options.handle(evento, corpo, { socket, get janela() { return janela; } });
      if (custom !== undefined) return custom;
    }
    switch (evento) {
      case 'troca:minha': return { ok: true, janela: copia(janela) };
      case 'lobby:auto': return { universoId: 'u1' };
      case 'troca:convidar':
        convites++;
        janela = { id: `troca-${convites}`, comQuem: options.destino ?? corpo, status: options.aguardar ? 'invited' : 'open', version: 1, minha: vazio(), dele: vazio() };
        socket.receber('troca:estado', copia(janela));
        return { ok: true };
      case 'troca:por':
        ofertas.push(copia(corpo.pacote));
        janela.minha = mesa(corpo.pacote);
        janela.version++;
        if (options.alterar) janela.minha.coins++;
        if (options.receber) janela.dele.zeni = 100;
        return { ok: true };
      case 'troca:travar': {
        assert.equal(corpo.version, janela.version);
        const pacote = ofertas.at(-1);
        if (!options.naoAtualizar) {
          if (!options.saldoAtrasado) player.zeni -= pacote.zeni;
          player.dragonCoins -= pacote.coins;
          for (const item of pacote.items) player.inventory.find(i => i.id === item.defId).qty -= item.qty;
          warriors = warriors.filter(w => !pacote.warriorIds.includes(w.id));
        }
        socket.receber('troca:fim', { id: janela.id, motivo: options.motivo ?? 'concluida' });
        janela = null;
        return { ok: true };
      }
      case 'troca:fechar': janela = null; return { ok: true };
      default: return { ok: true };
    }
  };
  const transferencia = criarTransferencia({
    socket, api, intervalo: 1, prazo: options.prazo ?? 500, ackMs: 20, onLog: s => logs.push(s),
    suspender: async () => { suspensoes++; }, retomar: async () => { retomadas++; }, atualizar: () => {}
  });
  t.after(() => transferencia.parar());
  return { socket, player, transferencia, logs, ofertas,
    get convites() { return convites; }, get retomadas() { return retomadas; }, get suspensoes() { return suspensoes; } };
}

test('trade envia itens e personagens em lotes sem moedas, espera confirmação real e retoma uma única vez', async t => {
  const env = ambiente(t, { itens: 8, warriors: 7 });
  await env.transferencia.iniciar('Conta Destino');
  assert.equal(env.convites, 3);
  assert.equal(env.suspensoes, 1);
  assert.equal(env.retomadas, 1);
  assert.equal(env.player.zeni, 2_500_000);
  assert.equal(env.player.dragonCoins, 50);
  assert.ok(env.ofertas.every(p => p.zeni === 0 && p.coins === 0));
  assert.equal(env.player.inventory.find(i => i.id === 'cap-grande').qty, 100);
  assert.equal(env.player.inventory.find(i => i.id === 'rev-l').qty, 10);
  assert.equal(env.ofertas.flatMap(p => p.warriorIds).length, 7);
  assert.ok(env.ofertas.every(p => p.items.length + p.warriorIds.length <= 6));
  assert.ok(env.logs.some(s => s.includes('3 lote(s)')));
  const events = env.socket.calls.map(c => c[0]);
  assert.ok(events.indexOf('lobby:auto') < events.indexOf('troca:convidar'));
  assert.equal(env.transferencia.ativa, false);
});

test('trade-money envia somente moedas, preserva reserva, inventário e personagens', async t => {
  const env = ambiente(t, { itens: 8, warriors: 7 });
  const inventory = copia(env.player.inventory);
  await env.transferencia.iniciar('Conta Destino', { dinheiro: true });
  assert.deepEqual(env.ofertas, [{ zeni: 1_500_000, coins: 50, items: [], warriorIds: [] }]);
  assert.equal(env.player.zeni, RESERVA_ZENI);
  assert.equal(env.player.dragonCoins, 0);
  assert.deepEqual(env.player.inventory, inventory);
  assert.equal(env.convites, 1);
  assert.equal(env.retomadas, 1);
});

test('trade sem itens livres não envia moedas; trade-money sem saldo disponível não abre convite', async t => {
  const env = ambiente(t, { itens: 0 });
  await env.transferencia.iniciar('Destino');
  assert.equal(env.convites, 0);
  env.player.zeni = RESERVA_ZENI;
  env.player.dragonCoins = 0;
  await env.transferencia.iniciar('Destino', { dinheiro: true });
  assert.equal(env.convites, 0);
});

test('trade-money consulta apenas player, sem acessar a box ou depender do inventário e equipe', async () => {
  const paths = [];
  const { pacote } = await carregarPacote({ async request(path) {
    paths.push(path);
    return { player: { zeni: 2_500_000, dragonCoins: 50 } };
  } }, { dinheiro: true });
  assert.deepEqual(paths, ['/player']);
  assert.deepEqual(pacote, { zeni: 1_500_000, coins: 50, items: [], warriorIds: [] });
});

test('nome próprio e janela existente são rejeitados antes de suspender', async t => {
  const env = ambiente(t);
  await env.transferencia.iniciar('origem');
  assert.equal(env.convites, 0);
  assert.equal(env.suspensoes, 0);
  env.socket.handle = async () => ({ ok: true, janela: { id: 'existente' } });
  await env.transferencia.iniciar('Destino');
  assert.equal(env.suspensoes, 0);
});

test('timeout do convite fecha a janela, não oferece e retoma; comando duplicado não envia novo convite', async t => {
  const env = ambiente(t, { aguardar: true, prazo: 20 });
  const task = env.transferencia.iniciar('Destino');
  assert.equal(env.transferencia.iniciar('Outro'), task);
  await task;
  assert.equal(env.convites, 1);
  assert.equal(env.ofertas.length, 0);
  assert.equal(env.retomadas, 1);
  assert.ok(env.socket.calls.some(c => c[0] === 'troca:fechar'));
});

test('oferta alterada e recursos da outra conta impedem confirmação', async t => {
  for (const option of [{ alterar: true }, { receber: true }]) {
    const env = ambiente(t, option);
    await env.transferencia.iniciar('Destino');
    assert.equal(env.socket.calls.some(c => c[0] === 'troca:travar'), false);
    assert.equal(env.retomadas, 1);
    assert.equal(env.player.zeni, 2500000);
  }
});

test('estado sem progresso após conclusão não repete lote', async t => {
  const env = ambiente(t, { naoAtualizar: true });
  await env.transferencia.iniciar('Destino');
  assert.equal(env.convites, 1);
  assert.equal(env.ofertas.length, 1);
  assert.ok(env.logs.some(s => s.includes('não será repetido')));
  assert.equal(env.retomadas, 1);
});

test('saldo atrasado com itens já removidos não permite gastar a reserva no próximo lote', async t => {
  const env = ambiente(t, { itens: 7, saldoAtrasado: true });
  env.player.zeni = 1500000;
  await env.transferencia.iniciar('Destino', { dinheiro: true });
  assert.equal(env.ofertas[0].zeni, 500000);
  assert.equal(env.convites, 1, 'não usa o saldo anterior para enviar outros 500 mil');
  assert.ok(env.logs.some(s => s.includes('não confirma o envio anterior')));
  assert.equal(env.retomadas, 1);
});

test('recusa de convite e falha ao entrar no Templo não oferecem recursos e retomam', async t => {
  for (const eventoRecusado of ['lobby:auto', 'troca:convidar']) {
    const env = ambiente(t, { handle(evento) {
      if (evento === eventoRecusado) return evento === 'lobby:auto' ? { erro: 'indisponível' } : { ok: false, error: 'destinatário offline' };
    } });
    await env.transferencia.iniciar('Destino');
    assert.equal(env.ofertas.length, 0);
    assert.equal(env.retomadas, 1);
  }
});

test('consulta sem campo janela segue o formato opcional da interface oficial', async t => {
  const env = ambiente(t, { handle(evento, _corpo, estado) {
    if (evento === 'troca:minha' && !estado.janela) return { ok: true };
  } });
  await env.transferencia.iniciar('Destino');
  assert.equal(env.convites, 1);
  assert.equal(env.retomadas, 1);
  assert.equal(env.player.zeni, 2_500_000);
});

test('janela de outro destinatário nunca recebe oferta nem é fechada pelo envio', async t => {
  const env = ambiente(t, { destino: 'Outra Conta' });
  const task = env.transferencia.iniciar('Destino');
  await until(() => env.logs.some(s => s.includes('não corresponde')));
  assert.equal(env.ofertas.length, 0);
  assert.equal(env.retomadas, 0);
  assert.equal(env.socket.calls.some(c => c[0] === 'troca:fechar'), false);
  // Simula o fechamento da janela alheia pela interface oficial.
  const handler = env.socket.handle;
  env.socket.handle = (evento, corpo) => evento === 'troca:minha' ? { ok: true, janela: null } : handler(evento, corpo);
  await task;
  assert.equal(env.retomadas, 1);
});

test('queda depois de por aguarda reconexão e fechamento sem reenviar', async t => {
  let caiu = false;
  const env = ambiente(t, { handle(evento, _corpo, { socket }) {
    if (evento === 'troca:por' && !caiu) {
      caiu = true;
      socket.connected = false;
      socket.receber('disconnect');
      throw new Error('ACK perdido');
    }
  } });
  const task = env.transferencia.iniciar('Destino');
  await until(() => caiu);
  await wait(10);
  assert.equal(env.retomadas, 0);
  env.socket.connected = true;
  env.socket.receber('connect');
  await task;
  assert.equal(env.convites, 1);
  assert.equal(env.socket.calls.filter(c => c[0] === 'troca:por').length, 1);
  assert.equal(env.socket.calls.some(c => c[0] === 'troca:travar'), false);
  assert.equal(env.retomadas, 1);
});

test('encerrar durante convite cancela e não retoma caçada nem faz novas ofertas', async t => {
  const env = ambiente(t, { aguardar: true });
  const task = env.transferencia.iniciar('Destino');
  await until(() => env.convites === 1);
  env.transferencia.parar();
  await task;
  assert.equal(env.retomadas, 0);
  assert.equal(env.ofertas.length, 0);
});

test('trade-r aguarda oferta e confirmação alheia, confirma a versão atual e não envia recursos', async t => {
  let consultas = 0;
  const env = ambiente(t, { handle(evento, corpo, { socket, janela }) {
    if (evento === 'troca:minha' && janela) {
      consultas++;
      if (consultas >= 2) janela.dele = { zeni: 10, coins: 2, items: [{ defId: 'db-1', qty: 1 }], warriors: [{ id: 'recebido' }] };
      if (consultas >= 3) { janela.deleTravada = true; janela.version = 4; }
    }
    if (evento === 'troca:travar') {
      assert.ok(consultas >= 3);
      assert.deepEqual(corpo, { id: janela.id, version: 4 });
      socket.receber('troca:fim', { id: janela.id, motivo: 'concluida' });
      return { ok: true };
    }
  } });
  const antes = copia(env.player);
  await env.transferencia.iniciar('Doador', { receber: true });
  assert.equal(env.convites, 1);
  assert.equal(env.ofertas.length, 0);
  assert.deepEqual(env.player, antes);
  assert.equal(env.socket.calls.filter(([e]) => e === 'troca:travar').length, 1);
  assert.equal(env.retomadas, 1);
  assert.ok(env.logs.some(s => s.includes('Recebimento concluído')));
});

test('trade-r não confirma mesa vazia, oferta não travada ou oferta própria alterada', async t => {
  for (const tipo of ['vazia', 'nao-travada', 'propria']) {
    const env = ambiente(t, { prazo: 20, handle(evento, corpo, { janela }) {
      if (evento === 'troca:minha' && janela) {
        janela.deleTravada = tipo !== 'nao-travada';
        if (tipo !== 'vazia') janela.dele.items = [{ defId: 'db-1', qty: 1 }];
        if (tipo === 'propria') janela.minha.zeni = 1;
      }
    } });
    await env.transferencia.iniciar('Doador', { receber: true });
    assert.equal(env.ofertas.length, 0);
    assert.equal(env.socket.calls.some(([e]) => e === 'troca:travar'), false);
    assert.equal(env.retomadas, 1);
  }
});
