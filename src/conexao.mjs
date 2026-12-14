import { io } from 'socket.io-client';
import { Captura } from './captura.mjs';
import { criarTransferencia } from './troca.mjs';
import { criarColeta } from './recompensas.mjs';
import { recuperarEquipe } from './recuperacao.mjs';
import { executarEquipe } from './equipe.mjs';
import { setTimeout as esperar } from 'node:timers/promises';
import { criarReposicaoCapsulas } from './reposicao-capsulas.mjs';

export function conectar({ origin, cookie, token, tabId, mapId, capsuleId, automatico, capBoss = false, capSpirit = false, mapSelector = null, lastMap = false, tradeApi = null, recompensasApi = null, onLog = () => {}, onFatal = () => {}, socketFactory = io, now = Date.now }) {
  const state = new Captura({ mapId, capsuleId, automatico, capBoss, capSpirit, onLog, now });
  state.lastMap = lastMap;
  state.farmEsferas = typeof mapSelector === 'function' && !lastMap;
  const socket = socketFactory(origin, {
    autoConnect: false, transports: ['websocket'],
    auth: { tabId, ...(token ? { token } : {}) },
    extraHeaders: { Origin: origin, ...(cookie ? { Cookie: cookie } : {}) },
    reconnection: true, reconnectionAttempts: 10, reconnectionDelay: 1500,
    reconnectionDelayMax: 15000, timeout: 15000
  });
  let closed = false;
  let suspenso = false;
  let noTemplo = false;
  let transferencia;
  let equipeEmAndamento = false;
  let mapaIniciado = null;
  let generation = 0;
  let transicionando = false;
  let parandoParaMapa = false;
  let proximaTrocaMapa = -Infinity;
  let stopTimer;
  let aguardandoDesde = now();
  let ultimoRoteamento = -Infinity;
  let recuperacoes = [];
  let errors = 0;
  let recuperando = false;
  let visitasMedico = [];
  const requisitosMapa = new Map();
  state.reporCapsulas = !!tradeApi;
  const reposicao = tradeApi ? criarReposicaoCapsulas({ api: tradeApi, state, now, onLog,
    disponivel: () => !closed && state.connected && state.started && !suspenso && !transicionando && !recuperando
  }) : null;
  const coleta = recompensasApi ? criarColeta({
    api: recompensasApi, onLog, now,
    disponivel: () => !closed && state.connected && state.started && !suspenso && !transicionando
  }) : null;
  const fatal = message => {
    if (closed) return;
    closed = true;
    coleta?.parar();
    transferencia?.parar();
    clearInterval(pump);
    state.disconnect();
    socket.disconnect();
    onFatal(message);
  };
  function objetivo() {
    if (!mapSelector) return { id: state.mapId };
    const result = mapSelector({ nivel: state.contaNivel, agora: now() + state.offset, requisitos: requisitosMapa });
    const target = typeof result === 'string' ? { id: result } : result;
    if (!target || typeof target.id !== 'string' || !target.id) throw new Error('Nenhum mapa válido foi encontrado.');
    return target;
  }
  async function recuperar() {
    if (closed || recuperando || !tradeApi) return;
    visitasMedico = visitasMedico.filter(time => now() - time < 300000);
    if (visitasMedico.length >= 3) {
      fatal('Equipe caiu repetidamente: limite de 3 visitas ao Médico em 5 minutos. Confira a dificuldade do mapa.');
      return;
    }
    visitasMedico.push(now());
    recuperando = true;
    transicionando = true;
    generation++;
    state.mudarMapa(state.mapId);
    socket.emit('hunt:stop');
    onLog('[RECUPERAÇÃO] Pausando caçada para reanimar equipe e repor até 100 poções médias.');
    try {
      await coleta?.pendente;
      const player = await recuperarEquipe(tradeApi, { onLog, ativo: () => !closed });
      if (closed) return;
      state.inventory(player.inventory);
      if (Number.isSafeInteger(player.accountLevel) && player.accountLevel > 0) state.contaNivel = player.accountLevel;
      recuperando = false;
      transicionando = false;
      if (state.connected) iniciarCacada(objetivo(), false);
    } catch (e) {
      if (!closed) fatal(`Não foi possível recuperar a equipe: ${e.message}`);
    } finally {
      recuperando = false;
    }
  }
  function iniciarCacada(target, retomada, recusados = new Set()) {
    if (closed || !state.connected) return;
    const current = ++generation;
    const anterior = state.mapId;
    transicionando = true;
    state.mudarMapa(target.id);
    aguardandoDesde = now();
    if (anterior !== target.id) onLog(`[MAPA] Mudando de ${anterior} para ${target.nome ?? target.id} (${target.id}) para ${lastMap || target.farmLevel ? 'upar no maior mapa liberado' : 'seguir o bônus diário'}.`);
    // O cliente oficial também usa hunt:start para trocar a caçada.
    socket.timeout(15000).emit('hunt:start', target.id, { retomada }, (error, ack) => {
      if (closed || current !== generation) return;
      if (error || ack?.ok !== true) {
        if (!error && tradeApi && /equipe est[áa] desmaiada/iu.test(ack?.error ?? '')) {
          void recuperar();
          return;
        }
        // Tanto o nível dos ticks quanto o requisito do catálogo podem divergir.
        // Só recupera recusas explícitas e não repete um mapa já recusado nesta cadeia.
        const recusa = !error && typeof ack?.error === 'string' &&
          ack.error.match(/exige N[ií]vel da Conta\s+(\d+)\.\s*O seu:\s*(\d+)/iu);
        const exigido = Number(recusa?.[1]);
        const confirmado = Number(recusa?.[2]);
        if (mapSelector && recusa && !recusados.has(target.id) && Number.isSafeInteger(exigido) &&
            Number.isSafeInteger(confirmado) && confirmado > 0 && confirmado < exigido) {
          recusados.add(target.id);
          requisitosMapa.set(target.id, exigido);
          state.contaNivel = confirmado;
          try {
            const permitido = objetivo();
            if (!recusados.has(permitido.id)) {
              proximaTrocaMapa = now() + 15000;
              onLog(`[MAPA] Servidor confirmou conta Lv.${confirmado}; ${target.nome ?? target.id} exige Lv.${exigido}. Retomando ${permitido.nome ?? permitido.id}; nova verificação em pelo menos 15 s.`);
              iniciarCacada(permitido, false, recusados);
              return;
            }
          } catch { /* Uma recusa incompatível continua sendo fatal. */ }
        }
        fatal(error ? 'O servidor não confirmou o início da caçada.' : `Caçada recusada em ${target.id}: ${String(ack?.error ?? 'resposta inválida')}${ack?.para ? ` (novo mapa: ${ack.para})` : ''}`);
        return;
      }
      if (ack.standby) { fatal('Farm Off já está ativo. Desative-o no jogo para usar este cliente.'); return; }
      mapaIniciado = target.id;
      state.started = true;
      transicionando = false;
      parandoParaMapa = false;
      aguardandoDesde = now();
      // Servidor calcula o combate; este cliente não executa emulação local.
      socket.emit('hunt:simulando', false);
      socket.emit('hunt:visivel', true);
      socket.emit('hunt:ready');
      const filtros = [state.capBoss && 'Boss', state.capSpirit && 'Spirit'].filter(Boolean);
      onLog(`[CAÇADA] Pronta em ${target.nome ?? target.id} (${target.id}). ${filtros.length ? `Capturas: ${filtros.join(' + ')}.` : 'Farm sem capturas.'}`);
    });
  }
  async function trocarMapa(target) {
    if (closed) return;
    if (!lastMap || !tradeApi) { iniciarCacada(target, false); return; }
    const current = ++generation;
    transicionando = true;
    parandoParaMapa = true;
    // A interface oficial envia hunt:stop ao sair da caçada. Isso permite que
    // o servidor finalize a sessão anterior antes de validar o próximo mapa.
    state.mudarMapa(state.mapId);
    socket.emit('hunt:stop');
    try {
      const { player } = await tradeApi.request('/player');
      if (closed || current !== generation || !state.connected) return;
      if (!Number.isSafeInteger(player?.accountLevel) || player.accountLevel < 1) {
        throw new Error('Nível salvo da conta indisponível.');
      }
      state.contaNivel = player.accountLevel;
      state.inventory(player.inventory);
      const confirmado = objetivo();
      if (confirmado.id !== target.id) {
        proximaTrocaMapa = now() + 15000;
        onLog(`[MAPA] Conta Lv.${player.accountLevel} confirmada no servidor; seguindo em ${confirmado.nome ?? confirmado.id}. Nova verificação de avanço em pelo menos 15 s.`);
      }
      iniciarCacada(confirmado, false);
    } catch (e) {
      if (!closed && current === generation) fatal(`Não foi possível confirmar o nível para trocar de mapa: ${e.message}`);
    }
  }
  socket.on('connect', () => {
    state.disconnect();
    state.connected = true;
    aguardandoDesde = now();
    errors = 0;
    if (recuperando) return;
    if (suspenso) { onLog('[TROCA] Reconectado; consultando o estado da troca antes de retomar.'); return; }
    onLog('Socket conectado; iniciando caçada no servidor.');
    try {
      const target = objetivo();
      if (lastMap && mapaIniciado && mapaIniciado !== target.id) void trocarMapa(target);
      else iniciarCacada(target, mapaIniciado === target.id);
    } catch (e) { fatal(`Não foi possível escolher a caçada: ${e.message}`); }
  });
  socket.on('hunt:sim', () => { if (!closed) socket.emit('hunt:simulando', false); });
  socket.on('hunt:tick', packet => {
    if (closed || noTemplo || parandoParaMapa || recuperando) return;
    try {
      if (state.tick(packet) && state.down && !suspenso && tradeApi) void recuperar();
    }
    catch { fatal('Formato de dados incompatível. Cliente encerrado para evitar capturas incorretas.'); }
  });
  socket.on('disconnect', () => {
    generation++;
    transicionando = false;
    parandoParaMapa = false;
    state.disconnect();
    if (!closed) onLog('Conexão interrompida; aguardando reconexão.');
  });
  socket.on('connect_error', e => {
    if (/token|auth|sess|unauthor|expir|login/i.test(e?.message ?? '')) {
      fatal('Autenticação recusada ou sessão expirada. Importe uma sessão válida.');
    } else if (++errors >= 10) fatal('Não foi possível conectar após 10 tentativas.');
    else onLog('Falha de conexão; nova tentativa com intervalo crescente.');
  });
  socket.on('session:busy', () => fatal('Esta conta está ativa em outra aba. Feche-a ou use --assumir conscientemente.'));
  socket.on('session:evicted', () => fatal('A conta foi assumida em outra aba. Cliente encerrado.'));
  socket.on('account:banned', () => fatal('Conta bloqueada pelo servidor. Consulte o jogo oficial.'));
  socket.on('hunt:error', e => { fatal(`Servidor interrompeu a caçada: ${String(e)}`); });
  socket.on('hunt:ended', () => { if (!suspenso && !parandoParaMapa && !recuperando && !transicionando) fatal('Caçada encerrada pelo servidor.'); });
  socket.on('hunt:fenda-trocou', () => { fatal('A Fenda mudou. Escolha o mapa atualizado antes de reiniciar.'); });
  socket.on('app:recarregar', () => fatal('Servidor solicitou atualização. Reinicie o cliente após verificar compatibilidade.'));
  socket.io?.on('reconnect_failed', () => fatal('Reconexão esgotada.'));
  const enviar = (body, ack) => socket.timeout(10000).emit('hunt:capture', body, ack);
  const pump = setInterval(() => {
    if (closed) return;
    if (suspenso) { if (state.pending) state.pump(enviar); return; }
    if (transicionando || recuperando) return;
    if (state.connected && state.started) {
      const ultimoDado = Number.isFinite(state.lastTick) ? state.lastTick : aguardandoDesde;
      if (now() - ultimoDado >= 15000) {
        recuperacoes = recuperacoes.filter(time => now() - time < 300000);
        if (recuperacoes.length >= 3) { fatal('Caçada sem atualizações repetidamente. Confira servidor, sessão e mapa antes de reiniciar.'); return; }
        recuperacoes.push(now());
        onLog('[CAÇADA] Sem dados há 15 s; reconectando para recuperar a caçada.');
        socket.disconnect();
        if (!closed) socket.connect();
        return;
      }
      if (mapSelector && now() >= proximaTrocaMapa && now() - ultimoRoteamento >= 1000) {
        ultimoRoteamento = now();
        try {
          const target = objetivo();
          if (target.id !== state.mapId) {
            // Aguarda o resultado/timeout da captura antes de trocar o mapa.
            if (state.pending) { state.pump(enviar); ultimoRoteamento = -Infinity; return; }
            void trocarMapa(target);
            return;
          }
        } catch (e) { fatal(`Falha na escolha do mapa: ${e.message}`); return; }
      }
    }
    void reposicao?.verificar();
    state.pump(enviar);
    void coleta?.verificar();
  }, 300);
  const cicloConta = {
    async suspender() {
      suspenso = true;
      await reposicao?.pendente;
      await coleta?.pendente;
      onLog('[TROCA] Pausando a caçada; aguardando captura e mudança de mapa pendentes.');
      while (!closed && (state.pending || transicionando || recuperando)) await esperar(50);
      if (closed || !state.connected) throw new Error('Conexão indisponível para pausar a caçada.');
      noTemplo = true;
      generation++;
      state.mudarMapa(state.mapId);
      socket.emit('hunt:stop');
    },
    atualizar(player) {
      state.inventory(player.inventory);
      const warrior = player.box?.find(w => w.id === player.activeWarriorId);
      state.perfil({
        contaNome: typeof player.trainer === 'string' ? player.trainer : player.trainer?.name,
        contaNivel: player.accountLevel,
        personagemAtual: warrior ? { id: warrior.id, nome: warrior.name ?? warrior.speciesId, nivel: warrior.level } : state.personagemAtual
      });
    },
    retomar() {
      if (closed || !state.connected) throw new Error('Sem conexão para retomar.');
      const target = objetivo();
      suspenso = false;
      noTemplo = false;
      iniciarCacada(target, false);
    }
  };
  if (tradeApi) transferencia = criarTransferencia({ socket, api: tradeApi, onLog, ...cicloConta });
  return {
    state,
    async configurarFarm({ id, selector = null, level = false }) {
      if (closed || suspenso || transicionando || recuperando || equipeEmAndamento || transferencia?.ativa) throw new Error('Aguarde a operação atual antes de trocar o farm.');
      while (!closed && state.pending) await esperar(50);
      if (closed) throw new Error('Cliente encerrado.');
      const target = selector ? selector({ nivel: state.contaNivel, agora: now() + state.offset, requisitos: requisitosMapa }) : { id };
      mapSelector = selector;
      lastMap = level;
      state.lastMap = level;
      state.farmEsferas = !!selector && !level;
      proximaTrocaMapa = -Infinity;
      if (state.connected) await trocarMapa(target);
      else state.mudarMapa(target.id);
    },
    trade(nome, options) {
      if (equipeEmAndamento) return Promise.resolve(onLog('[TROCA] Aguarde o comando de equipe em andamento.'));
      return transferencia?.iniciar(nome, options) ?? Promise.resolve(onLog('[TROCA] API da conta indisponível.'));
    },
    async equipe(comando, alvo = '') {
      if (!tradeApi) throw new Error('API da conta indisponível.');
      if (closed) throw new Error('Cliente encerrado.');
      if (equipeEmAndamento || transferencia?.ativa) throw new Error('Aguarde o comando de equipe ou troca em andamento.');
      equipeEmAndamento = true;
      const alterar = !comando.startsWith('ls-');
      try {
        if (alterar) await cicloConta.suspender();
        if (closed) return;
        await executarEquipe(tradeApi, comando, alvo, { atualizar: cicloConta.atualizar, onLog, ativo: () => !closed });
      } finally {
        try {
          if (alterar && !closed) {
            if (state.connected) await cicloConta.retomar();
            else { suspenso = false; noTemplo = false; }
          }
        } finally { equipeEmAndamento = false; }
      }
    },
    start() { if (!closed) socket.connect(); },
    async stop() {
      if (closed) return;
      closed = true;
      coleta?.parar();
      transferencia?.parar();
      clearInterval(pump);
      if (socket.connected && state.started) {
        socket.emit('hunt:stop');
        await new Promise(resolve => { stopTimer = setTimeout(resolve, 200); });
      }
      clearTimeout(stopTimer);
      state.disconnect();
      socket.disconnect();
    },
    close() { fatal('Cliente encerrado.'); }
  };
}
