import test from 'node:test';
import assert from 'node:assert/strict';
import { Rendimento } from '../src/rendimento.mjs';
import { Captura } from '../src/captura.mjs';
import { formatarDrops, formatarStatus, formatarTaxa } from '../src/logs.mjs';

const packet = (time, session) => ({ snapshot: { mapId: 'h03', serverNow: time, enemies: [] }, session, events: [], downMsLeft: null });

test('drops raros em 155 minutos não são arredondados para zero ou uma esfera/h', () => {
  let clock = 100000;
  const farm = new Rendimento(() => clock);
  farm.registrar(packet(clock, { defeated: 7000, drops: { 'db-2': { name: 'Esfera 2', qty: 1 }, 'db-5': { name: 'Esfera 5', qty: 1 } } }));
  clock += 155 * 60000;
  assert.ok(Math.abs(farm.status().esferasShenlongHora - 0.7741935484) < 0.000001);
  assert.ok(Math.abs(farm.detalhar()[0].porHora - 0.3870967742) < 0.000001);
  assert.match(formatarDrops(farm.status(), farm.detalhar()).join('\n'), /0,39\/h/);
  assert.match(formatarStatus(farm.status()), /Esferas Shenlong: 2 \(0,77\/h\)/);
  assert.equal(formatarTaxa(0), '0');
  assert.equal(formatarTaxa(0.0001), '<0,01');
  assert.equal(formatarTaxa(null), '?');
});

test('soma deltas de abates e drops, deduplica o pacote e calcula taxas depois de um minuto', () => {
  let clock = 100000;
  const farm = new Rendimento(() => clock);
  const p = packet(clock, { defeated: 2, drops: { armor: { name: 'Sucata', qty: 3 } } });
  farm.registrar(p);
  farm.registrar(p);
  assert.equal(farm.status().abates, 2);
  assert.equal(farm.status().itens, 3);
  assert.equal(farm.status().itensHora, null);
  clock += 60000;
  farm.registrar(packet(clock, { defeated: 1, drops: { armor: { name: 'Sucata', qty: 2 }, raro: { name: 'Raro', qty: 1 } } }));
  assert.equal(farm.status().abates, 3);
  assert.equal(farm.status().abatesHora, 180);
  assert.equal(farm.status().itens, 6);
  assert.equal(farm.status().itensHora, 360);
  assert.deepEqual(farm.detalhar().map(x => [x.id, x.quantidade, x.porHora]), [['armor', 5, 300], ['raro', 1, 60]]);
});

test('inventário não é confundido com drops; dados ausentes são desconhecidos, não zero', () => {
  const farm = new Rendimento(() => 100000);
  farm.registrar({ ...packet(100000), delta: { inventory: [{ id: 'armor', qty: 10000 }] } });
  assert.equal(farm.status().itens, null);
  assert.equal(farm.status().abates, null);
  assert.match(formatarDrops(farm.status(), farm.detalhar())[0], /ainda não enviou/);
});

test('deltas vazios preservam totais; metadados inválidos e histórico excessivo não incham o estado', () => {
  const farm = new Rendimento(() => 100000);
  farm.registrar(packet(100000, { defeated: 1, drops: { ok: { qty: 2 }, bad: { qty: -1 }, nan: { qty: NaN } } }));
  farm.registrar(packet(100001, { defeated: 0, drops: {} }));
  assert.equal(farm.status().itens, 2);
  const drops = Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`item${i}`, { qty: 1 }]));
  farm.registrar(packet(100002, { drops }));
  assert.equal(farm.status().itens, 602);
  assert.equal(farm.drops.size, 512);
});

test('contadores sobrevivem à reconexão; time caído avisa apenas na transição', () => {
  const logs = [];
  let clock = 100000;
  const state = new Captura({ mapId: 'h03', now: () => clock, onLog: s => logs.push(s) });
  state.tick(packet(clock, { defeated: 2, drops: { armor: { name: 'Sucata', qty: 3 } } }));
  state.disconnect();
  clock++;
  state.tick({ ...packet(clock, { defeated: 0, drops: {} }), downMsLeft: 5000 });
  clock++;
  state.tick({ ...packet(clock, { defeated: 0, drops: {} }), downMsLeft: 4000 });
  assert.equal(logs.length, 1);
  assert.match(logs[0], /Time caído/);
  assert.equal(state.status().itens, 3);
  assert.equal(state.status().abates, 2);
  clock++;
  state.tick(packet(clock, { defeated: 0, drops: {} }));
  assert.match(logs[1], /Time recuperado/);
  assert.match(formatarDrops(state.status(), state.rendimento.detalhar()).join('\n'), /│ Sucata\s+│\s+3\s+│/);
  assert.match(formatarStatus(state.status()), /Abates: 2.*Itens: 3/);
});

test('drops ordena nomes em português e mantém cabeçalho e valores nas mesmas colunas', () => {
  const itens = [
    { nome: 'Zinco', quantidade: 1000, porHora: 25 },
    { nome: 'Esfera 10', quantidade: 2, porHora: null },
    { nome: 'Água', quantidade: 3, porHora: 0.5 },
    { nome: 'Esfera 2', quantidade: 1, porHora: 0 }
  ];
  const tabela = formatarDrops({ itens: 1006, tempoSessaoSegundos: 120 }, itens);
  const linhas = tabela.filter(linha => linha.startsWith('│'));
  assert.deepEqual(linhas.map(linha => linha.split('│')[1].trim()), ['Nome', 'Água', 'Esfera 2', 'Esfera 10', 'Zinco']);
  const posicoes = linha => [...linha.matchAll(/│/g)].map(match => match.index);
  for (const linha of linhas) assert.deepEqual(posicoes(linha), posicoes(linhas[0]));
  assert.match(tabela.join('\n'), /Quantidade.*Por hora/);
  assert.match(tabela.join('\n'), /aguardando 1 min/);
  assert.equal(itens[0].nome, 'Zinco', 'não modifica a lista original');
});
