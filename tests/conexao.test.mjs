import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { conectar } from '../src/conexao.mjs';
import { criarSeletorUltimoMapa } from '../src/ultimo-mapa.mjs';
import { criarSeletorDiario } from '../src/radar.mjs';
import { readFile } from 'node:fs/promises';
import { formatarStatus } from '../src/logs.mjs';
import { EventEmitter } from 'node:events';

const wait = ms => new Promise(r => setTimeout(r, ms));

test('comandos de equipe pausam alterações, bloqueiam concorrência e retomam mesmo após recusa', async t => {
  const incoming = new EventEmitter();
  const events = [];
  const socket = {
    connected: false, io: new EventEmitter(),
    on: (...args) => incoming.on(...args), off: (...args) => incoming.off(...args), timeout() { return this; },
    emit(evento, ...args) {
      events.push(evento);
      if (evento === 'hunt:start') queueMicrotask(() => args.at(-1)(null, { ok: true }));
      if (evento === 'hunt:stop') queueMicrotask(() => incoming.emit('hunt:ended'));
    },
    connect() { this.connected = true; incoming.emit('connect'); },
    disconnect() { this.connected = false; incoming.emit('disconnect'); }
  };
  let liberar;
  const gate = new Promise(r => { liberar = r; });
  const player = { team: ['g1'], activeWarriorId: 'g1', inventory: [], box: [{ id: 'g1', name: 'Goku', level: 10 }], accountLevel: 10 };
  const api = { async request(path, method) {
    if (method === 'POST') { events.push(path); await gate; throw new Error('Equipe cheia'); }
    return path === '/player' ? { player } : { pages: 1, warriors: player.box };
  } };
  const fatal = [];
  const client = conectar({ origin: 'http://teste.local', socketFactory: () => socket, mapId: 'h03', tradeApi: api, onFatal: s => fatal.push(s) });
  t.after(() => client.stop());
  client.start();
  await until(() => client.state.started);
  await client.equipe('ls-p');
  assert.equal(events.includes('hunt:stop'), false);
  const alteracao = client.equipe('e-q', 'g1');
  await until(() => events.includes('/team/add'));
  await assert.rejects(client.equipe('s-p', 'g1'), /andamento/);
  await client.trade('Destino', { receber: true });
  assert.equal(events.includes('troca:convidar'), false);
  liberar();
  await assert.rejects(alteracao, /Equipe cheia/);
  await until(() => client.state.started);
  assert.equal(events.filter(e => e === 'hunt:start').length, 2);
  assert.equal(events.filter(e => e === 'hunt:stop').length, 1);
  assert.deepEqual(fatal, []);
});

for (const motivo of ['inicio', 'tick']) {
  test(`recuperação automática por ${motivo}: médico, estoque até 100 e retomada`, async t => {
    const incoming = new EventEmitter();
    const outgoing = new EventEmitter();
    const peer = { emit: (...args) => queueMicrotask(() => incoming.emit(...args)) };
    const socket = {
      connected: false, io: new EventEmitter(),
      on: (...args) => incoming.on(...args), timeout() { return this; },
      off: (...args) => incoming.off(...args),
      emit: (...args) => queueMicrotask(() => outgoing.emit(...args)),
      connect() { this.connected = true; incoming.emit('connect'); },
      disconnect() { this.connected = false; incoming.emit('disconnect'); }
    };
    const calls = [];
    let starts = 0;
    let stops = 0;
    {
      outgoing.on('hunt:start', (_map, options, ack) => {
        starts++;
        assert.equal(options.retomada, false);
        ack(null, motivo === 'inicio' && starts === 1 ? { ok: false, error: 'Sua equipe está desmaiada. Passe no Médico da cidade.' } : { ok: true });
      });
      outgoing.on('hunt:stop', () => { stops++; peer.emit('hunt:ended'); });
      outgoing.on('hunt:ready', () => peer.emit('hunt:tick', {
        snapshot: { mapId: 'h03', serverNow: Date.now(), enemies: [], allDown: motivo === 'tick' && starts === 1 },
        events: [], downMsLeft: null
      }));
    }
    const fatals = [];
    const player = { accountLevel: 38, zeni: 10000, inventory: [{ id: 'pot-m', qty: 85 }],
      autoHelper: { autoCatch: false, autoCatchSpirit: false, potionId: 'pot-m', potionThreshold: 60 } };
    const client = conectar({ origin: 'http://teste.local', socketFactory: () => socket, cookie: 'session=test', tabId: 't', mapId: 'h03',
      onFatal: m => fatals.push(m), tradeApi: { async request(...args) { calls.push(args); return { player }; } } });
    t.after(() => client.stop());
    client.start();
    await until(() => starts === 2 && client.state.started);
    assert.equal(stops, 1);
    assert.deepEqual(calls.map(c => c[0]), ['/medic/heal', '/player', '/shop/buy', '/player']);
    assert.deepEqual(calls[2], ['/shop/buy', 'POST', { defId: 'pot-m', qty: 15 }]);
    assert.deepEqual(fatals, []);
    assert.equal(client.state.down, false);
    // Desmaios repetidos não deixam o cliente gastar indefinidamente.
    for (let n = 0; n < 3; n++) {
      peer.emit('hunt:tick', { snapshot: { mapId: 'h03', serverNow: Date.now(), enemies: [], allDown: true }, downMsLeft: 1000 });
      if (n < 2) await until(() => starts === n + 3 && client.state.started);
    }
    await until(() => fatals.length === 1);
    assert.match(fatals[0], /3 visitas/);
    assert.equal(calls.filter(c => c[0] === '/medic/heal').length, 3);
  });
}

test('coleta automática acompanha a conexão e para ao encerrar o cliente', async t => {
  const { io, origin } = await server(t);
  let clock = Date.parse('2026-11-28T12:00:00Z');
  const calls = [];
  io.on('connection', socket => {
    socket.on('hunt:start', (_map, _opts, ack) => ack({ ok: true }));
    socket.on('hunt:ready', () => socket.emit('hunt:tick', {
      snapshot: { mapId: 'h03', serverNow: clock, enemies: [] }, events: [], downMsLeft: null
    }));
  });
  const client = conectar({
    origin, cookie: 'session=test', tabId: 't', mapId: 'h03', now: () => clock,
    recompensasApi: { async request(path) {
      calls.push(path);
      if (path === '/health/live') return { agora: clock };
      if (path === '/player') return { player: { vipUntil: clock + 86400000 } };
      if (path === '/saga') return { sagaId: 'saga-1', estado: { pontos: 1000, premium: false, resgFree: 0, resgPremium: 0 } };
      return {};
    } }
  });
  t.after(() => client.stop());
  await wait(350);
  assert.deepEqual(calls, []);
  client.start();
  await until(() => calls.includes('/saga/resgatar'));
  assert.ok(calls.includes('/daily/claim'));
  await client.stop();
  const total = calls.length;
  clock += 60000;
  await wait(350);
  assert.equal(calls.length, total);
});
async function until(fn, timeout = 6000) {
  const end = Date.now() + timeout;
  while (!fn()) { if (Date.now() > end) throw new Error('Condição não atingida'); await wait(20); }
}
async function server(t) {
  const http = createServer();
  const io = new Server(http);
  io.use((socket, next) => socket.handshake.headers.cookie === 'session=test' ? next() : next(new Error('auth required')));
  await new Promise(r => http.listen(0, '127.0.0.1', r));
  t.after(async () => { await new Promise(r => io.close(r)); if (http.listening) await new Promise(r => http.close(r)); });
  return { io, origin: `http://127.0.0.1:${http.address().port}` };
}

test('Socket.IO real: autenticação, ordem start/ready, binário compacto e captura por ID', async t => {
  const { io, origin } = await server(t);
  const received = [];
  let peer;
  io.on('connection', socket => {
    peer = socket;
    assert.equal(socket.handshake.auth.tabId, 'test-tab');
    socket.on('hunt:start', (map, options, ack) => {
      received.push(['start', map, options]);
      ack({ ok: true });
    });
    socket.on('hunt:simulando', v => received.push(['simulando', v]));
    socket.on('hunt:ready', () => {
      received.push(['ready']);
      const snap = { mapId: 'h03', serverNow: Date.now(), enemies: [
        { id: 'normal', speciesId: 'kuririn', spirit: false, isBoss: false, alive: false, downedUntil: Date.now() + 10000 },
        { id: 'spirit-id', speciesId: 'kuririn', name: 'Kuririn', spirit: true, isBoss: false, alive: true }
      ] };
      socket.emit('hunt:tick', Buffer.from(JSON.stringify({ snapshot: snap, events: [], downMsLeft: null })));
      setTimeout(() => socket.emit('hunt:tick', {
        snapshot: { ...snap, serverNow: Date.now(), enemies: [
          { ...snap.enemies[0] }, { id: 'spirit-id', alive: false, downedUntil: Date.now() + 10000 }
        ] }, events: [], downMsLeft: null
      }), 50);
    });
    socket.on('hunt:capture', (body, ack) => {
      received.push(['capture', body]);
      ack({ ok: true });
      socket.emit('hunt:tick', {
        snapshot: { mapId: 'h03', serverNow: Date.now(), enemies: [] },
        events: [{ kind: 'captured', enemyId: body.enemyId }], downMsLeft: null
      });
    });
    socket.on('hunt:stop', () => received.push(['stop']));
  });
  const fatal = [];
  const client = conectar({ origin, cookie: 'session=test', tabId: 'test-tab', mapId: 'h03', capsuleId: 'cap-media', automatico: true, capSpirit: true, onFatal: m => fatal.push(m) });
  t.after(() => client.stop());
  client.start();
  await until(() => client.state.stats.capturados === 1);
  assert.deepEqual(received[0], ['start', 'h03', { retomada: false }]);
  assert.ok(received.find(e => e[0] === 'simulando' && e[1] === false));
  assert.deepEqual(received.find(e => e[0] === 'capture')[1], { enemyId: 'spirit-id', capsuleId: 'cap-media' });
  assert.equal(client.state.enemies.size, 0);
  assert.deepEqual(fatal, []);
  peer.emit('session:evicted');
  await until(() => fatal.length > 0);
  assert.equal(client.state.connected, false);
});

test('autenticação inválida encerra sem iniciar caçada', async t => {
  const { origin } = await server(t);
  let message;
  const client = conectar({ origin, cookie: 'session=wrong', tabId: 't', mapId: 'h03', onFatal: m => { message = m; } });
  t.after(() => client.stop());
  client.start();
  await until(() => message);
  assert.match(message, /Autenticação/);
  assert.equal(client.state.stats.enviados, 0);
});

test('socket vivo sem ticks é reconectado; retomada e contadores são preservados', async t => {
  const { io, origin } = await server(t);
  let clock = 100000;
  const starts = [];
  io.on('connection', socket => {
    socket.on('hunt:start', (_map, options, ack) => { starts.push(options); ack({ ok: true }); });
    socket.on('hunt:ready', () => {
      socket.emit('hunt:tick', {
        snapshot: { mapId: 'h03', serverNow: clock, enemies: [] },
        events: [], downMsLeft: null, session: { defeated: 1, drops: { armor: { name: 'Sucata', qty: 2 } } }
      });
    });
  });
  const logs = [];
  const client = conectar({ origin, cookie: 'session=test', tabId: 't', mapId: 'h03', now: () => clock, onLog: s => logs.push(s) });
  t.after(() => client.stop());
  client.start();
  await until(() => client.state.stats.ticks >= 1);
  clock += 16000;
  await until(() => starts.length >= 2 && client.state.stats.ticks >= 2);
  assert.deepEqual(starts, [{ retomada: false }, { retomada: true }]);
  assert.equal(client.state.status().abates, 2);
  assert.equal(client.state.status().itens, 4);
  assert.ok(logs.some(s => s.includes('Sem dados há 15 s')));
});

test('reconexão retoma sem repetir captura anterior e zera cache compacto', async t => {
  const { io, origin } = await server(t);
  let connections = 0;
  const starts = [];
  const captures = [];
  const expiry = Date.now() + 30000;
  io.on('connection', socket => {
    const generation = ++connections;
    socket.on('hunt:start', (map, options, ack) => { starts.push(options); ack({ ok: true }); });
    socket.on('hunt:ready', () => {
      socket.emit('hunt:tick', {
        snapshot: { mapId: 'h03', serverNow: Date.now(), enemies: [{ id: 'boss-id', speciesId: 'kuririn', isBoss: true, spirit: false, alive: false, downedUntil: expiry }] },
        events: [], downMsLeft: null
      });
    });
    socket.on('hunt:capture', (body, ack) => {
      captures.push(body);
      ack({ ok: true });
      if (generation === 1) socket.conn.close(); // Queda de transporte, sem resposta final.
    });
  });
  const client = conectar({ origin, cookie: 'session=test', tabId: 't', mapId: 'h03', automatico: true, capBoss: true });
  t.after(() => client.stop());
  client.start();
  await until(() => connections >= 2 && client.state.started, 10000);
  await wait(1500);
  assert.equal(captures.length, 1);
  assert.deepEqual(starts.slice(0, 2), [{ retomada: false }, { retomada: true }]);
});

test('farm sem flags nunca lança cápsulas, mesmo com Spirit e Boss disponíveis', async t => {
  const { io, origin } = await server(t);
  const captures = [];
  io.on('connection', socket => {
    socket.on('hunt:start', (_map, _opts, ack) => ack({ ok: true }));
    socket.on('hunt:ready', () => socket.emit('hunt:tick', {
      snapshot: { mapId: 'h03', serverNow: Date.now(), enemies: [
        { id: 's', speciesId: 'kuririn', spirit: true, isBoss: false, alive: false, downedUntil: Date.now() + 10000 },
        { id: 'b', speciesId: 'kuririn', spirit: false, isBoss: true, alive: false, downedUntil: Date.now() + 10000 }
      ] }, events: [], downMsLeft: null,
      session: { defeated: 2, drops: { 'db-1': { name: 'Esfera 1', qty: 1 }, 'nb-2': { name: 'Namek', qty: 1 } } }
    }));
    socket.on('hunt:capture', body => captures.push(body));
  });
  const client = conectar({ origin, cookie: 'session=test', tabId: 't', mapId: 'h03' });
  t.after(() => client.stop());
  client.start();
  await until(() => client.state.stats.ticks >= 1);
  await wait(700);
  assert.equal(client.state.resume(), false);
  assert.deepEqual(captures, []);
  assert.equal(client.state.status().esferasShenlong, 1);
  assert.equal(client.state.status().itens, 2);
});

test('roteador diário aguarda captura, troca no dia/nível e ignora snapshots do mapa antigo', async t => {
  const { io, origin } = await server(t);
  let clock = Date.parse('2026-11-25T23:59:58Z');
  const virada = Date.parse('2026-11-26T00:00:00Z');
  const expiry = clock + 10000;
  const starts = [];
  const captures = [];
  let peer;
  const packet = (map, eventos = [], contaNivel = 199) => ({
    snapshot: { mapId: map, serverNow: clock, enemies: map === 'h03' ? [{ id: 'spirit', name: 'Kuririn', speciesId: 'kuririn', spirit: true, isBoss: false, alive: false, downedUntil: expiry }] : [] },
    events: eventos, downMsLeft: null, delta: { accountLevel: contaNivel },
    session: { defeated: 0, drops: {} }
  });
  io.on('connection', socket => {
    peer = socket;
    socket.on('hunt:start', (map, options, ack) => {
      socket.data.map = map;
      starts.push([map, options.retomada]);
      ack({ ok: true });
    });
    socket.on('hunt:ready', () => {
      if (socket.data.map !== 'h03') socket.emit('hunt:tick', packet('h03')); // dado antigo atrasado
      socket.emit('hunt:tick', packet(socket.data.map, [], socket.data.map === 'h05' ? 200 : 199));
    });
    socket.on('hunt:capture', (body, ack) => { captures.push(body); ack({ ok: true }); });
  });
  const client = conectar({
    origin, cookie: 'session=test', tabId: 't', mapId: 'h03', capSpirit: true, now: () => clock,
    mapSelector: ({ nivel, agora }) => ({ id: nivel >= 200 ? 'h05' : agora >= virada ? 'h04' : 'h03' })
  });
  t.after(() => client.stop());
  client.state.perfil({ contaNivel: 199 });
  client.start();
  await until(() => captures.length === 1);
  clock += 3000;
  await wait(700);
  assert.equal(starts.length, 1, 'não troca com captura pendente');
  peer.emit('hunt:tick', packet('h03', [{ kind: 'captureFail', enemyId: 'spirit' }]));
  await until(() => client.state.mapId === 'h04' && client.state.started);
  assert.deepEqual(starts, [['h03', false], ['h04', false]]);
  assert.equal(client.state.enemies.size, 0, 'cache do mapa antigo descartado');
  client.state.pause('pausa do usuário');
  clock += 1200;
  peer.emit('hunt:tick', packet('h04', [], 200));
  await until(() => client.state.mapId === 'h05' && client.state.started);
  assert.equal(client.state.automatico, false, 'troca de mapa preserva pausa da captura');
  assert.deepEqual(starts[2], ['h05', false]);
  assert.equal(captures.length, 1);
});

test('mapa diário recusado por outro motivo encerra sem tentar destinos arbitrários', async t => {
  const { io, origin } = await server(t);
  const starts = [];
  io.on('connection', socket => socket.on('hunt:start', (map, _options, ack) => { starts.push(map); ack({ ok: false, error: 'PODER_INSUFICIENTE' }); }));
  let message;
  const client = conectar({ origin, cookie: 'session=test', tabId: 't', mapId: 'h03', mapSelector: () => ({ id: 'h04' }), onFatal: m => { message = m; } });
  t.after(() => client.stop());
  client.start();
  await until(() => message);
  assert.match(message, /PODER_INSUFICIENTE/);
  assert.deepEqual(starts, ['h04']);
});

test('esferas recua após recusas por nível, mantém o farm e retoma o diário ao liberar', async t => {
  const { io, origin } = await server(t);
  const mapas = JSON.parse(await readFile(new URL('../data/mapas.json', import.meta.url), 'utf8'));
  let clock = Date.parse('2026-12-09T00:02:37Z');
  let nivel = 154;
  const starts = [];
  const fatal = [];
  let peer;
  const packet = mapId => ({
    snapshot: { mapId, serverNow: clock, enemies: [] },
    events: [], downMsLeft: null, delta: { accountLevel: nivel }
  });
  io.on('connection', socket => {
    peer = socket;
    socket.on('hunt:start', (map, _options, ack) => {
      starts.push(map);
      const exigido = map === 'h101' ? 159 : map === 'h03' ? 155 : 1;
      if (nivel < exigido) {
        ack({ ok: false, error: `Inimigo exige Nível da Conta ${exigido}. O seu: ${nivel}. O inimigo lá tem ~4084 de poder.` });
        return;
      }
      socket.data.map = map;
      ack({ ok: true });
    });
    socket.on('hunt:ready', () => socket.emit('hunt:tick', packet(socket.data.map)));
  });
  const client = conectar({
    origin, cookie: 'session=test', tabId: 't', mapId: 'h101', capSpirit: true,
    mapSelector: criarSeletorDiario(mapas), now: () => clock, onFatal: m => fatal.push(m)
  });
  t.after(() => client.stop());
  client.state.perfil({ contaNivel: nivel });
  client.state.pause('Pausa do usuário.');
  client.start();
  await until(() => starts.length === 3 && client.state.started);
  const anterior = criarSeletorUltimoMapa(mapas)({ nivel, requisitos: new Map([['h101', 159], ['h03', 155]]) }).id;
  assert.deepEqual(starts, ['h101', 'h03', anterior]);
  clock += 2000;
  await wait(650);
  assert.equal(starts.length, 3, 'não repete mapas recusados a cada ciclo');
  for (const [novoNivel, esperado] of [[155, 'h03'], [158, 'h03'], [159, 'h101']]) {
    nivel = novoNivel;
    clock += 16000;
    peer.emit('hunt:tick', packet(client.state.mapId));
    await until(() => client.state.contaNivel === nivel && client.state.mapId === esperado && client.state.started);
    await wait(650);
  }
  assert.deepEqual(starts, ['h101', 'h03', anterior, 'h03', 'h101']);
  assert.equal(client.state.farmEsferas, true);
  assert.equal(client.state.lastMap, false);
  assert.equal(client.state.automatico, false);
  assert.equal(client.state.capSpirit, true);
  assert.deepEqual(fatal, []);
});

test('last-map inicia no maior mapa e acompanha desbloqueios recebidos do servidor', async t => {
  const { io, origin } = await server(t);
  const mapas = JSON.parse(await readFile(new URL('../data/mapas.json', import.meta.url), 'utf8'));
  const starts = [];
  const logs = [];
  let peer;
  let clock = 100000;
  const packet = nivel => ({
    snapshot: { mapId: starts.at(-1), serverNow: clock, enemies: [] },
    events: [], downMsLeft: null, delta: { accountLevel: nivel }
  });
  io.on('connection', socket => {
    peer = socket;
    socket.on('hunt:start', (map, options, ack) => { starts.push(map); ack({ ok: true }); });
    socket.on('hunt:ready', () => socket.emit('hunt:tick', packet(starts.length === 1 ? 153 : 154)));
  });
  const client = conectar({
    origin, cookie: 'session=test', tabId: 't', mapId: 'h01', lastMap: true,
    mapSelector: criarSeletorUltimoMapa(mapas), now: () => clock, onLog: m => logs.push(m)
  });
  t.after(() => client.stop());
  client.state.perfil({ contaNivel: 153 });
  client.start();
  await until(() => client.state.started && client.state.stats.ticks >= 1);
  assert.deepEqual(starts, ['h03']);
  assert.equal(client.state.status().farmEsferas, false);
  assert.match(formatarStatus(client.state.status()), /upar\/maior mapa/);
  clock += 1200;
  peer.emit('hunt:tick', packet(154));
  await until(() => client.state.mapId === 'h101' && client.state.started);
  assert.deepEqual(starts, ['h03', 'h101']);
  assert.ok(logs.some(m => m.includes('upar no maior mapa liberado')));
  assert.ok(logs.every(m => !m.includes('bônus diário')));
});

test('trade aguarda captura, para a caçada, entra no Templo e retoma last-map com filtros e contadores', async t => {
  const { io, origin } = await server(t);
  const mapas = JSON.parse(await readFile(new URL('../data/mapas.json', import.meta.url), 'utf8'));
  const events = [];
  const logs = [];
  const fatal = [];
  let peer;
  let map = 'h03';
  let janela = null;
  let ofereceu = false;
  const player = {
    trainer: { name: 'Origem' }, accountLevel: 153, zeni: 2000000, dragonCoins: 5,
    team: ['ativo'], activeWarriorId: 'ativo', box: [{ id: 'ativo', name: 'Kuririn', level: 40 }],
    inventory: [{ id: 'cap-grande', qty: 100 }, { id: 'pot-l', qty: 50 }, { id: 'db-1', qty: 1 }]
  };
  const tick = (enemies = [], events = []) => ({
    snapshot: { mapId: map, serverNow: Date.now(), enemies }, events, downMsLeft: null
  });
  io.on('connection', socket => {
    peer = socket;
    socket.on('hunt:start', (id, options, ack) => { map = id; events.push(['start', id, options.retomada]); ack({ ok: true }); });
    socket.on('hunt:ready', () => socket.emit('hunt:tick', tick(map === 'h03' ? [
      { id: 'boss', speciesId: 'kuririn', isBoss: true, alive: false, downedUntil: Date.now() + 30000 }
    ] : [])));
    socket.on('hunt:capture', (_body, ack) => { events.push(['capture']); ack({ ok: true }); });
    socket.on('hunt:stop', () => { events.push(['stop']); socket.emit('hunt:ended'); });
    socket.on('lobby:auto', (body, ack) => { events.push(['templo', body.area]); ack({ universoId: 'u1' }); });
    socket.on('lobby:sair', () => events.push(['sair']));
    socket.on('troca:minha', (_body, ack) => ack({ ok: true, janela }));
    socket.on('troca:convidar', (nome, ack) => {
      events.push(['convite', nome]);
      janela = { id: 'troca-1', comQuem: nome, status: 'open', version: 1,
        minha: { zeni: 0, coins: 0, items: [], warriors: [] }, dele: { zeni: 0, coins: 0, items: [], warriors: [] } };
      socket.emit('troca:estado', janela);
      ack({ ok: true });
    });
    socket.on('troca:por', ({ pacote }, ack) => {
      ofereceu = true;
      assert.deepEqual(pacote, { zeni: 0, coins: 0, items: [{ defId: 'db-1', qty: 1 }], warriorIds: [] });
      janela.minha = { ...pacote, warriors: [] };
      janela.version++;
      ack({ ok: true });
    });
    socket.on('troca:travar', (_body, ack) => {
      player.accountLevel = 154;
      player.inventory = player.inventory.filter(i => i.id !== 'db-1');
      socket.emit('troca:fim', { id: janela.id, motivo: 'concluida' });
      janela = null;
      ack({ ok: true });
    });
  });
  const api = { async request(path) { return path === '/player' ? { player: structuredClone(player) } : { warriors: [], pages: 0 }; } };
  const client = conectar({
    origin, cookie: 'session=test', tabId: 't', mapId: 'h03', capBoss: true, automatico: true,
    mapSelector: criarSeletorUltimoMapa(mapas), lastMap: true, tradeApi: api,
    onLog: s => logs.push(s), onFatal: s => fatal.push(s)
  });
  t.after(() => client.stop());
  client.state.perfil({ contaNome: 'Origem', contaNivel: 153 });
  client.state.inventory(player.inventory);
  client.start();
  await until(() => client.state.pending);
  const trade = client.trade('Conta Destino');
  await wait(400);
  assert.equal(events.some(e => e[0] === 'stop'), false, 'não interrompe captura pendente');
  peer.emit('hunt:tick', tick([], [{ kind: 'captured', enemyId: 'boss' }]));
  await trade;
  await until(() => client.state.mapId === 'h101' && client.state.started);
  assert.equal(ofereceu, true);
  assert.equal(client.state.automatico, true);
  assert.equal(client.state.capBoss, true);
  assert.equal(client.state.stats.capturados, 1);
  assert.equal(client.state.stock, 100);
  assert.deepEqual(events.filter(e => e[0] === 'start'), [['start', 'h03', false], ['start', 'h101', false]]);
  assert.ok(events.findIndex(e => e[0] === 'stop') < events.findIndex(e => e[0] === 'templo'));
  assert.ok(events.findIndex(e => e[0] === 'templo') < events.findIndex(e => e[0] === 'convite'));
  assert.deepEqual(fatal, []);
  assert.ok(logs.some(s => s.includes('Caçada retomada')));
});

test('last-map finaliza a caçada e confirma o nível salvo antes de avançar', async t => {
  const { io, origin } = await server(t);
  const mapas = JSON.parse(await readFile(new URL('../data/mapas.json', import.meta.url), 'utf8'));
  const events = [];
  const fatal = [];
  let salvo = 6;
  let peer;
  io.on('connection', socket => {
    peer = socket;
    socket.on('hunt:start', (map, _options, ack) => {
      events.push(`start:${map}`);
      socket.data.map = map;
      if (map === 'h155' && salvo < 7) { ack({ ok: false, error: 'Mestre Kame exige Nível da Conta 7. O seu: 6.' }); return; }
      ack({ ok: true });
    });
    socket.on('hunt:ready', () => socket.emit('hunt:tick', {
      snapshot: { mapId: socket.data.map, serverNow: Date.now(), enemies: [] },
      events: [], downMsLeft: null, delta: { accountLevel: salvo }
    }));
    socket.on('hunt:stop', () => { events.push('stop'); salvo = 7; socket.emit('hunt:ended'); });
  });
  const api = { async request() {
    // A consulta HTTP só lê o nível persistido após o processamento do stop.
    await until(() => events.includes('stop'));
    events.push('player');
    return { player: { accountLevel: salvo } };
  } };
  const client = conectar({
    origin, cookie: 'session=test', tabId: 't', mapId: 'h01', lastMap: true,
    mapSelector: criarSeletorUltimoMapa(mapas), tradeApi: api, onFatal: m => fatal.push(m)
  });
  t.after(() => client.stop());
  client.state.perfil({ contaNivel: 6 });
  client.start();
  await until(() => client.state.stats.ticks >= 1);
  peer.emit('hunt:tick', { snapshot: { mapId: 'h01', serverNow: Date.now(), enemies: [] }, events: [], downMsLeft: null, delta: { accountLevel: 7 } });
  await until(() => client.state.mapId === 'h155' && client.state.started);
  assert.deepEqual(events, ['start:h01', 'stop', 'player', 'start:h155']);
  assert.deepEqual(fatal, []);
});

test('last-map aceita nível 6 na recusa, retorna ao mapa permitido e só tenta avançar após intervalo', async t => {
  const { io, origin } = await server(t);
  const mapas = JSON.parse(await readFile(new URL('../data/mapas.json', import.meta.url), 'utf8'));
  let clock = 100000;
  let salvo = 6;
  const starts = [];
  const logs = [];
  const fatal = [];
  let peer;
  io.on('connection', socket => {
    peer = socket;
    socket.on('hunt:start', (map, _options, ack) => {
      starts.push(map);
      if (map === 'h155' && salvo === 6) {
        ack({ ok: false, error: 'Mestre Kame exige Nível da Conta 7. O seu: 6. O inimigo lá tem ~1519 de poder.' });
        return;
      }
      socket.data.map = map;
      ack({ ok: true });
    });
    socket.on('hunt:ready', () => socket.emit('hunt:tick', {
      snapshot: { mapId: socket.data.map, serverNow: clock, enemies: [] },
      events: [], downMsLeft: null, delta: { accountLevel: 7 }
    }));
    socket.on('hunt:stop', () => socket.emit('hunt:ended'));
  });
  const api = { async request() { return { player: { accountLevel: 7 } }; } };
  const client = conectar({
    origin, cookie: 'session=test', tabId: 't', mapId: 'h01', lastMap: true, capSpirit: true,
    mapSelector: criarSeletorUltimoMapa(mapas), tradeApi: api, now: () => clock,
    onLog: m => logs.push(m), onFatal: m => fatal.push(m)
  });
  t.after(() => client.stop());
  client.state.perfil({ contaNivel: 6 });
  client.state.pause('Pausa do usuário.');
  client.start();
  await until(() => starts.length === 3 && client.state.started);
  assert.deepEqual(starts, ['h01', 'h155', 'h01']);
  assert.ok(logs.some(m => m.includes('Servidor confirmou conta Lv.6')));
  clock += 1200;
  await wait(500);
  assert.equal(starts.length, 3, 'tick adiantado não causa repetição imediata');
  salvo = 7;
  clock += 15000;
  peer.emit('hunt:tick', { snapshot: { mapId: 'h01', serverNow: clock, enemies: [] }, events: [], downMsLeft: null, delta: { accountLevel: 7 } });
  await until(() => starts.length === 4 && client.state.started);
  assert.equal(starts[3], 'h155');
  assert.equal(client.state.automatico, false);
  assert.equal(client.state.capSpirit, true);
  assert.deepEqual(fatal, []);
});

test('last-map aprende requisitos divergentes, recua por múltiplas recusas e libera Bardock no nível 40', async t => {
  const { io, origin } = await server(t);
  const mapas = JSON.parse(await readFile(new URL('../data/mapas.json', import.meta.url), 'utf8'));
  const starts = [];
  const fatal = [];
  let clock = 100000;
  let nivel = 34;
  let peer;
  io.on('connection', socket => {
    peer = socket;
    socket.on('hunt:start', (map, _options, ack) => {
      starts.push(map);
      const exigido = map === 'h152' ? 40 : map === 'h141' ? 35 : 1;
      if (nivel < exigido) {
        ack({ ok: false, error: `Mapa exige Nível da Conta ${exigido}. O seu: ${nivel}. O inimigo lá tem ~1895 de poder.` });
        return;
      }
      socket.data.map = map;
      ack({ ok: true });
    });
    socket.on('hunt:ready', () => socket.emit('hunt:tick', {
      snapshot: { mapId: socket.data.map, serverNow: clock, enemies: [] },
      events: [], downMsLeft: null, delta: { accountLevel: nivel }
    }));
  });
  const client = conectar({
    origin, cookie: 'session=test', tabId: 't', mapId: 'h152', lastMap: true,
    mapSelector: criarSeletorUltimoMapa(mapas), now: () => clock, onFatal: m => fatal.push(m)
  });
  t.after(() => client.stop());
  client.state.perfil({ contaNivel: nivel });
  client.start();
  await until(() => starts.length === 3 && client.state.started);
  assert.deepEqual(starts, ['h152', 'h141', 'h140']);
  for (const [novoNivel, esperado] of [[35, 'h141'], [39, 'h141'], [40, 'h152']]) {
    nivel = novoNivel;
    clock += 16000;
    peer.emit('hunt:tick', {
      snapshot: { mapId: client.state.mapId, serverNow: clock, enemies: [] },
      events: [], downMsLeft: null, delta: { accountLevel: nivel }
    });
    await until(() => client.state.contaNivel === nivel);
    await wait(650);
    assert.equal(client.state.mapId, esperado);
    assert.equal(client.state.started, true);
  }
  assert.deepEqual(starts, ['h152', 'h141', 'h140', 'h141', 'h152']);
  assert.deepEqual(fatal, []);
});

test('last-map mantém o mapa atual quando o nível salvo ainda não liberou o próximo', async t => {
  const { io, origin } = await server(t);
  const mapas = JSON.parse(await readFile(new URL('../data/mapas.json', import.meta.url), 'utf8'));
  const starts = [];
  io.on('connection', socket => {
    socket.on('hunt:start', (map, _options, ack) => { starts.push(map); ack({ ok: true }); });
    socket.on('hunt:ready', () => socket.emit('hunt:tick', {
      snapshot: { mapId: 'h01', serverNow: Date.now(), enemies: [] }, events: [], downMsLeft: null, delta: { accountLevel: 7 }
    }));
  });
  const client = conectar({
    origin, cookie: 'session=test', tabId: 't', mapId: 'h01', lastMap: true,
    mapSelector: criarSeletorUltimoMapa(mapas), tradeApi: { async request() { return { player: { accountLevel: 6 } }; } }
  });
  t.after(() => client.stop());
  client.state.perfil({ contaNivel: 6 });
  client.start();
  await until(() => starts.length >= 2 && client.state.started);
  await wait(500);
  assert.deepEqual(starts, ['h01', 'h01']);
});
