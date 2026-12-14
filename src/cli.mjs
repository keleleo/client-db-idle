#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { randomUUID } from 'node:crypto';
import { io } from 'socket.io-client';
import { Api, ORIGIN, normalizeSession } from './sessao.mjs';
import { conectar } from './conexao.mjs';
import { CAPSULAS } from './captura.mjs';
import { preparar } from './preparar.mjs';
import { formatarStatus, formatarDrops } from './logs.mjs';
import { lerOpcoes } from './opcoes.mjs';
import { expandirMapas, criarSeletorDiario } from './radar.mjs';
import { criarSeletorUltimoMapa } from './ultimo-mapa.mjs';

let opts = {};

async function perguntar(texto) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try { return (await rl.question(texto)).trim(); } finally { rl.close(); }
}

async function secreto(texto) {
  if (!process.stdin.isTTY) throw new Error('Use um terminal interativo ou um arquivo --sessao.');
  process.stdout.write(texto);
  const raw = process.stdin.isRaw;
  process.stdin.setRawMode(true);
  process.stdin.resume();
  return new Promise((resolveSecret, reject) => {
    let input = '';
    const finish = (error) => {
      process.stdin.off('data', onData);
      process.stdin.setRawMode(raw ?? false);
      process.stdin.pause();
      process.stdout.write('\n');
      if (error) reject(error); else resolveSecret(input.trim());
    };
    const onData = buffer => {
      for (const char of buffer.toString('utf8')) {
        if (char === '\u0003') { finish(new Error('Importação cancelada.')); return; }
        if (char === '\r' || char === '\n') { finish(); return; }
        if (char === '\u007f' || char === '\b') input = input.slice(0, -1);
        else if (char >= ' ') input += char;
        if (input.length > 32768) { finish(new Error('Cookie maior que o esperado.')); return; }
      }
    };
    process.stdin.on('data', onData);
  });
}

function mostrarAjuda() {
  console.log("Dragon Ball Idle — cliente mínimo\nUso: node src/cli.mjs [--sessao ARQUIVO] [--mapa ID]\nSem --mapa, retoma a última atividade salva na sessão.\nOpções: --ajuda, --mapas, --importar-sessao, --diagnostico, --observar,\n--assumir.\nComandos durante a execução:\n  farm-esferas              Farm diário de esferas; apaga o mapa fixo salvo\n  level-farm                Farm no maior mapa liberado\n  mapa ID ou NOME            Define mapa fixo\n  set-capsula ID             cap-comum, cap-media, cap-grande, cap-lendaria\n  captura-regra REGRA         boss, spirit, boss,spirit ou all (qualquer inimigo)\n  status / drops             Consulta estado / itens recebidos\n  pausar-captura / ativar-captura\n  sair\n  trade NOME                Envia itens e personagens livres, sem moedas\n  trade-money NOME          Envia zeni e Dragon Coins (reserva 1 milhão de zeni)\n  trade-r NOME              Recebe recursos\n  ls-t / ls-p                Lista equipe / personagens\n  e-q / u-q / s-p ID ou NOME  Equipa / desequipa / seleciona principal\nCaptura funciona junto ao farm de esferas, de level ou de mapa fixo.\nMapa e level-farm desativam esferas. Não há status periódico.");
}

async function diagnostico() {
  const health = await fetch(`${ORIGIN}/health/live`, { signal: AbortSignal.timeout(15000) });
  console.log(`Servidor HTTP: ${health.status}`);
  const caps = await fetch(`${ORIGIN}/auth/capabilities`, { signal: AbortSignal.timeout(15000) }).then(r => r.json());
  console.log(`Login oficial exige verificação no navegador: ${!!caps.turnstileSiteKey}`);
  const result = await new Promise(resolveProbe => {
    const socket = io(ORIGIN, { transports: ['websocket'], auth: { tabId: randomUUID() }, reconnection: false, timeout: 10000 });
    const timer = setTimeout(() => { socket.disconnect(); resolveProbe('timeout'); }, 12000);
    const done = value => { clearTimeout(timer); socket.disconnect(); resolveProbe(value); };
    socket.on('connect', () => done('conectou-sem-iniciar-cacada'));
    socket.on('connect_error', e => done(/token|auth|sess|login|unauthor/i.test(e.message) ? 'autenticacao-exigida' : 'conexao-recusada'));
  });
  console.log(`Socket sem credenciais: ${result}. Nenhuma caçada iniciada.`);
}

async function main() {
  opts = lerOpcoes(process.argv.slice(2));
  if (opts.ajuda) { mostrarAjuda(); return; }
  if (opts.diagnostico) { await diagnostico(); return; }
  const mapas = JSON.parse(await readFile(new URL('../data/mapas.json', import.meta.url), 'utf8'));
  const mapasExpandidos = expandirMapas(mapas);
  if (opts.mapas) {
    for (const m of mapasExpandidos) console.log(`${m.id.padEnd(12)} ${m.nome} — ${m.regiao} — conta Lv.${m.nivelMinimo}+`);
    return;
  }
  const sessionPath = resolve(opts.sessao ?? 'sessao.local.json');
  if (opts['importar-sessao']) {
    console.log('Faça login no site oficial. Copie o cabeçalho Cookie de uma requisição GET /player no DevTools.');
    console.log('O Cookie dá acesso à conta. Cole somente aqui; não envie no chat. A entrada ficará oculta.');
    const session = normalizeSession({ cookie: await secreto('Cookie: '), tabId: randomUUID() });
    const api = new Api(session);
    await api.request('/auth/me');
    await writeFile(sessionPath, JSON.stringify(api.session, null, 2) + '\n', { mode: 0o600, flag: 'wx' }).catch(e => {
      if (e.code === 'EEXIST') throw new Error('Arquivo de sessão já existe. Escolha outro com --sessao NOVO-ARQUIVO.');
      throw e;
    });
    console.log('Sessão validada e salva localmente. Feche a aba do jogo antes de iniciar o cliente.');
    return;
  }
  const saved = existsSync(sessionPath) ? JSON.parse(await readFile(sessionPath, 'utf8')) : {};
  const atividade = saved.atividade ?? {};
  let capsuleId = atividade.capsula ?? 'cap-grande';
  let mapId = opts.mapa ?? atividade.mapa;
  let modo = opts.mapa ? 'mapa' : atividade.modo ?? 'mapa';
  let regra = atividade.regra ?? '';
  let automatico = !opts.observar && atividade.automatico !== false;
  if (!CAPSULAS.includes(capsuleId)) throw new Error('Cápsula salva inválida.');
  const resolverMapa = value => {
    const nome = value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const matches = mapasExpandidos.filter(m => m.id === value || m.nome.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase() === nome);
    if (matches.length !== 1) throw new Error('Mapa ambíguo ou desconhecido. Consulte --mapas.');
    return matches[0].id;
  };
  if (modo === 'mapa') {
    const escolha = mapId || await perguntar('Mapa (ID/nome), farm-esferas ou level-farm: ');
    if (escolha === 'farm-esferas' || escolha === 'level-farm') modo = escolha === 'farm-esferas' ? 'esferas' : 'level';
    else mapId = resolverMapa(escolha);
  }
  let session;
  if (saved.cookie || saved.token) session = normalizeSession(saved);
  else session = normalizeSession({ cookie: await secreto('Cookie: ') });
  // Não imprime cookies, tokens ou conteúdo do arquivo de sessão.
  const secrets = [session.cookie, session.token].filter(Boolean);
  const log = message => {
    let text = String(message).replace(/[\r\n\u001b]/g, ' ');
    for (const secret of secrets) text = text.split(secret).join('[oculto]');
    console.log(`[${new Date().toLocaleTimeString('pt-BR')}] ${text.slice(0, 1000)}`);
  };
  const api = new Api(session);
  // O corpo completo da conta não é mantido em memória.
  let { inventory, perfil } = await preparar(api, { assumir: !!opts.assumir, onLog: log });
  let mapSelector = null;
  let offsetInicial = 0;
  if ((modo === 'esferas')) {
    const antes = Date.now();
    const horario = await api.request('/health/live');
    if (!Number.isFinite(horario?.agora)) throw new Error('Horário do servidor indisponível; não é possível escolher o mapa diário com segurança.');
    offsetInicial = horario.agora - (antes + Date.now()) / 2;
    mapSelector = criarSeletorDiario(mapas);
    const target = mapSelector({ nivel: perfil.contaNivel, agora: Date.now() + offsetInicial });
    mapId = target.id;
    log(`[ESFERAS] Caçada diária: ${target.nome} (${target.id}); bônus diário ×2 por abate, independente de Radar. Mudança diária ou por nível é acompanhada automaticamente.`);
  }
  if ((modo === 'level')) {
    mapSelector = criarSeletorUltimoMapa(mapas);
    const target = mapSelector({ nivel: perfil.contaNivel });
    mapId = target.id;
    log(`[UPAR] Maior mapa liberado por nível: ${target.nome} (${target.id}); conta Lv.${target.nivelMinimo}+. Novos mapas são acompanhados automaticamente ao subir de nível.`);
  }
  const filtros = regra ? [regra] : [];
  log(`Objetivo: ${(modo === 'level') ? 'upar no maior mapa liberado' : (modo === 'esferas') ? 'esferas no mapa diário' : 'farm no mapa fixo'}; mapa: ${mapId}. ${filtros.length ? `Capturas: ${filtros.join(' + ')}; cápsula: ${capsuleId}; ${opts.observar ? 'observação' : 'automático'}.` : 'Captura desativada (sem parâmetros --cap-*).'}`);
  log('Comandos: status, drops, pausar-captura, ativar-captura, trade NOME, trade-money NOME, trade-r NOME, farm-esferas, level-farm, mapa ID, set-capsula ID, captura-regra REGRA, sair.');
  let done;
  const finished = new Promise(r => { done = r; });

  let input;
  let client;
  let stopping = false;
  const stop = async message => {
    if (stopping) return;
    stopping = true;
    if (message) log(message);
    await salvar();
    input?.close();
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
    await client?.stop();
    done();
  };
  const interrupt = () => { void stop('Encerrando caçada e conexão.'); };
  client = conectar({
    origin: ORIGIN, ...api.session, mapId, capsuleId, automatico,
    capBoss: !!regra.split(',').includes('boss') || regra === 'all', capSpirit: !!regra.split(',').includes('spirit') || regra === 'all', mapSelector,
    lastMap: !!(modo === 'level'),
    tradeApi: api,
    recompensasApi: api,
    onLog: log, onFatal: message => { process.exitCode = 1; void stop(message); }
  });
  client.state.capAll = regra === 'all';
  client.state.inventory(inventory);
  client.state.perfil(perfil);
  client.state.offset = offsetInicial;
  inventory = null;
  perfil = null;
  const status = () => log(formatarStatus(client.state.status(), { mapaNome: mapasExpandidos.find(m => m.id === client.state.mapId)?.nome, ramMB: Math.round(process.memoryUsage().rss / 1048576) }));
  let gravacao = Promise.resolve();
  function salvar() {
    const atual = { modo, ...(modo === 'mapa' ? { mapa: client.state.mapId } : {}), capsula: client.state.capsuleId, regra, automatico: client.state.automatico };
    gravacao = gravacao.catch(() => {}).then(() => writeFile(sessionPath, JSON.stringify({ ...saved, ...api.session, atividade: atual }, null, 2) + '\n', { mode: 0o600 }));
    return gravacao;
  }
  if (process.stdin.isTTY) {
    input = createInterface({ input: process.stdin, output: process.stdout });
    let comandos = Promise.resolve();
    input.on('line', line => { comandos = comandos.then(async () => {
      const equipe = line.trim().match(/^(ls-t|ls-p|e-q|u-q|s-p)(?:\s+(.*))?$/i);
      if (equipe) {
        void client.equipe(equipe[1].toLowerCase(), equipe[2] ?? '').catch(e => log(`[EQUIPE] ${e.message}`));
        return;
      }
      const trade = line.trim().match(/^(trade-money|trade-r|trade)(?:\s+(.*))?$/i);
      if (trade) {
        void client.trade(trade[2] ?? '', { receber: trade[1].toLowerCase() === 'trade-r', dinheiro: trade[1].toLowerCase() === 'trade-money' }).catch(() => log('[TROCA] Troca interrompida.'));
        return;
      }
      const [comando, ...partes] = line.trim().split(/\s+/);
      const valor = partes.join(' ');
      if (['farm-esferas', 'level-farm', 'mapa'].includes(comando)) {
        if (comando === 'farm-esferas') {
          const antes = Date.now();
          const horario = await api.request('/health/live');
          if (!Number.isFinite(horario?.agora)) throw new Error('Horário do servidor indisponível.');
          client.state.offset = horario.agora - (antes + Date.now()) / 2;
        }
        await client.configurarFarm(comando === 'mapa' ? { id: resolverMapa(valor) } : { selector: comando === 'level-farm' ? criarSeletorUltimoMapa(mapas) : criarSeletorDiario(mapas), level: comando === 'level-farm' });
        modo = comando === 'mapa' ? 'mapa' : comando === 'level-farm' ? 'level' : 'esferas';
        await salvar();
        return;
      }
      if (comando === 'set-capsula') {
        if (!CAPSULAS.includes(valor)) throw new Error('Use set-capsula ' + CAPSULAS.join(' | '));
        if (client.state.pending) throw new Error('Aguarde a captura pendente.');
        const { player } = await api.request('/player');
        if (!Array.isArray(player?.inventory)) throw new Error('Estoque indisponível.');
        if (client.state.pending) throw new Error('Aguarde a captura pendente.');
        client.state.capsuleId = valor;
        client.state.inventory(player.inventory);
        await salvar();
        return;
      }
      if (comando === 'captura-regra') {
        const filtros = valor.toLowerCase().split(',').map(x => x.trim());
        if (!filtros.length || !filtros.every(x => ['boss', 'spirit'].includes(x)) && valor !== 'all') throw new Error('Use captura-regra boss | spirit | boss,spirit | all');
        regra = valor === 'all' ? 'all' : [...new Set(filtros)].join(',');
        client.state.capAll = regra === 'all';
        client.state.capBoss = regra === 'all' || filtros.includes('boss');
        client.state.capSpirit = regra === 'all' || filtros.includes('spirit');
        client.state.resume();
        await salvar();
        return;
      }
      switch (line.trim().toLowerCase()) {
        case 'status': status(); break;
        case 'drops': formatarDrops(client.state.status(), client.state.rendimento.detalhar()).forEach(log); break;
        case 'pausar-captura': client.state.pause('Captura pausada pelo usuário.'); break;
        case 'ativar-captura': log(client.state.resume() ? 'Captura automática ativada para os filtros escolhidos.' : 'Nenhum filtro de captura escolhido. Use captura-regra boss, spirit, boss,spirit ou all.'); break;
        case 'sair': void stop('Encerrando caçada e conexão.'); break;
        default: mostrarAjuda();
      }
      await salvar();
    }).catch(e => log(e.message)); });
    input.on('close', () => { if (!stopping) void stop('Entrada encerrada.'); });
  }
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  log('Digite status para consultar o estado atual.');
  await salvar();
  status();
  client.start();
  await finished;
}

try { await main(); }
catch (e) {
  // Erros de rede não são serializados: podem conter cabeçalhos privados.
  const known = e?.name === 'TypeError' || e?.name === 'TimeoutError';
  console.error(e?.name === 'SyntaxError' ? 'Arquivo de sessão JSON inválido.' : known ? 'Não foi possível acessar o servidor. Confira a conexão.' : String(e.message).replace(/[\r\n\u001b]/g, ' ').slice(0, 500));
  process.exitCode = 1;
}
