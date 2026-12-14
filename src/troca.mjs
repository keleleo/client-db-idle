import { setTimeout as esperar } from 'node:timers/promises';

// Catálogo/protocolo público verificado em 27/11/2026:
// chunk-WWHKIAJO.js, chunk-XEJZG75T.js, chunk-ME6KUJLP.js.
export const RESERVA_ZENI = 1_000_000;
export const LIMITE_TROCA = 6;
const normalizar = nome => String(nome ?? '').trim().toLocaleLowerCase('pt-BR');
const inteiro = n => Number.isSafeInteger(n) && n >= 0;
const texto = valor => String(valor ?? '').replace(/[\r\n\u001b]/g, ' ').slice(0, 200);

export function itemProtegido(item, player = {}) {
  const nome = String(item.name ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const helper = player.autoHelper ?? {};
  return /^(cap-|pot-|rev-)/.test(item.id) || item.id === 'senzu' ||
    item.kind === 'capsule' || /capsula|pocao|reviv|cura|\bvida\b|senzu/.test(nome) ||
    Object.entries(helper).some(([key, value]) => /potion|heal|revive|cura/i.test(key) && value === item.id) ||
    player.itensTrancados?.includes(item.id) || item.locked === true || item.vinculado === true ||
    item.tradable === false || item.tradeable === false;
}

function idsEquipe(player) {
  if (!Array.isArray(player.team)) throw new Error('Equipe indisponível; não é possível preservar os personagens em uso.');
  const ids = player.team.map(w => {
    if (typeof w === 'string') return w;
    if (w === null) return null;
    const id = w?.warriorId ?? w?.id ?? w?.warrior?.id;
    if (typeof id !== 'string') throw new Error('Formato de equipe desconhecido.');
    return id;
  });
  return new Set([...ids, player.activeWarriorId].filter(Boolean));
}

export function montarPacote(player, warriors = [], { dinheiro = false } = {}) {
  if (!inteiro(player?.zeni) || !inteiro(player?.dragonCoins)) {
    throw new Error('Saldo indisponível para montar a troca.');
  }
  if (dinheiro) return { zeni: Math.max(0, player.zeni - RESERVA_ZENI), coins: player.dragonCoins, items: [], warriorIds: [] };
  if (!Array.isArray(player.inventory)) {
    throw new Error('Saldo ou inventário indisponível para montar a troca.');
  }
  const equipe = idsEquipe(player);
  const items = [];
  const vistos = new Set();
  for (const item of player.inventory) {
    if (typeof item?.id !== 'string' || !inteiro(item.qty) || vistos.has(item.id)) throw new Error('Inventário incompatível.');
    vistos.add(item.id);
    if (item.qty > 0 && !itemProtegido(item, player) && items.length < LIMITE_TROCA) items.push({ defId: item.id, qty: item.qty });
  }
  const warriorIds = [];
  for (const w of warriors) {
    if (typeof w?.id !== 'string') throw new Error('Personagem incompatível.');
    if (!equipe.has(w.id) && !w.locked && !w.vinculado && w.tradable !== false && w.tradeable !== false &&
        !warriorIds.includes(w.id) && items.length + warriorIds.length < LIMITE_TROCA) warriorIds.push(w.id);
  }
  return { zeni: 0, coins: 0, items, warriorIds };
}

export const pacoteVazio = pacote => !pacote.zeni && !pacote.coins && !pacote.items.length && !pacote.warriorIds.length;

// A mesa usa warriors; o comando troca:por recebe warriorIds.
export function conferirOferta(oferta, pacote) {
  if (!oferta || oferta.zeni !== pacote.zeni || oferta.coins !== pacote.coins ||
      !Array.isArray(oferta.items) || !Array.isArray(oferta.warriors)) return false;
  const items = oferta.items.map(i => `${i.defId}:${i.qty}`).sort();
  const esperados = pacote.items.map(i => `${i.defId}:${i.qty}`).sort();
  const warriors = oferta.warriors.map(w => w.id).sort();
  return JSON.stringify(items) === JSON.stringify(esperados) &&
    JSON.stringify(warriors) === JSON.stringify([...pacote.warriorIds].sort());
}

export async function carregarPacote(api, options = {}) {
  const { player } = await api.request('/player');
  let pacote = montarPacote(player, [], options);
  if (options.dinheiro) return { player, pacote };
  const warriors = [];
  const vistos = new Set();
  let paginas;
  for (let page = 1; pacote.items.length + pacote.warriorIds.length < LIMITE_TROCA; page++) {
    const result = await api.request(`/box?excludeTeam=true&excludeLocked=true&page=${page}`);
    if (!Array.isArray(result?.warriors) || !inteiro(result.pages) || result.pages > 10000 ||
        (result.pages === 0 && result.warriors.length > 0) ||
        (result.pages > 0 && page > result.pages) || (paginas !== undefined && result.pages !== paginas)) {
      throw new Error('Paginação dos personagens incompatível.');
    }
    paginas = result.pages;
    for (const w of result.warriors) {
      if (vistos.has(w.id)) throw new Error('Personagem repetido na paginação.');
      vistos.add(w.id);
      warriors.push(w);
    }
    pacote = montarPacote(player, warriors, options);
    if (page >= paginas) break;
  }
  return { player, pacote };
}

export function criarTransferencia({ socket, api, suspender, retomar, atualizar, onLog = () => {}, intervalo = 1000, prazo = 120000, ackMs = 10000 }) {
  let tarefa = null;
  let encerrado = false;
  let contexto = null;
  const verificar = () => {
    if (encerrado) throw new Error('Cliente encerrado.');
    if (!socket.connected || contexto?.desconectou) throw new Error('Conexão interrompida durante a troca; o envio não será repetido.');
  };
  const pedir = (evento, corpo) => new Promise((resolve, reject) => {
    if (!socket.connected || encerrado) { reject(new Error('Sem conexão para consultar a troca.')); return; }
    socket.timeout(ackMs).emit(evento, corpo, (error, ack) => {
      if (error) reject(new Error(`Sem confirmação de ${evento}.`));
      else resolve(ack);
    });
  });
  const acao = async (evento, corpo) => {
    verificar();
    const ack = await pedir(evento, corpo);
    verificar();
    if (ack?.ok !== true) throw new Error(`${evento} recusado: ${texto(ack?.error ?? 'resposta inválida')}`);
    return ack;
  };
  const minha = async () => {
    const ack = await pedir('troca:minha', null);
    if (ack?.ok !== true) throw new Error('Não foi possível consultar a janela de troca.');
    // A interface oficial também trata janela omitida como ausência de troca.
    return ack.janela ?? null;
  };
  function reconhecer(janela) {
    if (!janela || typeof janela.id !== 'string' || normalizar(janela.comQuem) !== normalizar(contexto.nome) ||
        (contexto.id && contexto.id !== janela.id)) throw new Error('A janela de troca não corresponde à conta e ao convite solicitados.');
    contexto.id = janela.id;
    return janela;
  }
  const mudou = janela => {
    if (contexto?.convidou && normalizar(janela?.comQuem) === normalizar(contexto.nome) &&
        typeof janela?.id === 'string' && (!contexto.id || contexto.id === janela.id)) contexto.id = janela.id;
  };
  const terminou = fim => { if (contexto?.id && fim?.id === contexto.id) contexto.fim = fim.motivo; };
  const desconectou = () => { if (contexto) contexto.desconectou = true; };
  socket.on('troca:estado', mudou);
  socket.on('troca:fim', terminou);
  socket.on('disconnect', desconectou);
  const pausa = () => esperar(intervalo, undefined, { signal: contexto.abort.signal });

  async function lote(pacote, receber = false) {
    Object.assign(contexto, { id: null, fim: null, convidou: true });
    onLog(receber ? `[TROCA] Enviando convite para ${contexto.nome}; aguardando a outra conta oferecer recursos e confirmar. Sua oferta ficará vazia.` : `[TROCA] Enviando convite para ${contexto.nome}; ${pacote.items.length} tipos de itens, ${pacote.warriorIds.length} personagens, ${pacote.zeni} zeni e ${pacote.coins} Dragon Coins. Aguarde o aceite e a confirmação da outra conta.`);
    await acao('troca:convidar', contexto.nome);
    const limite = Date.now() + prazo;
    let colocou = false;
    let confirmou = false;
    let versaoTravada = -1;
    while (Date.now() < limite) {
      verificar();
      if (contexto.fim) {
        if (contexto.fim !== 'concluida' || !confirmou) throw new Error(`Troca encerrada: ${texto(contexto.fim)}.`);
        return;
      }
      const janela = await minha();
      verificar();
      if (!janela) {
        if (contexto.fim === 'concluida' && confirmou) return;
        throw new Error(`Janela encerrada sem confirmação de conclusão${contexto.fim ? `: ${texto(contexto.fim)}` : ''}.`);
      }
      reconhecer(janela);
      if (janela.status === 'invited') { await pausa(); continue; }
      if (!Number.isSafeInteger(janela.version) || janela.version < 0) throw new Error('Versão de troca inválida.');
      if (receber) {
        if (!conferirOferta(janela.minha, pacote)) throw new Error('A oferta própria foi alterada; recebimento interrompido.');
        const oferta = janela.dele;
        if (!oferta || !inteiro(oferta.zeni) || !inteiro(oferta.coins) || !Array.isArray(oferta.items) || !Array.isArray(oferta.warriors)) throw new Error('Oferta recebida incompatível.');
        const temRecursos = oferta.zeni > 0 || oferta.coins > 0 || oferta.items.length > 0 || oferta.warriors.length > 0;
        if (temRecursos && janela.deleTravada === true && !janela.minhaTravada && janela.version !== versaoTravada) {
          confirmou = true;
          versaoTravada = janela.version;
          await acao('troca:travar', { id: contexto.id, version: janela.version });
        }
        await pausa();
        continue;
      }
      if (!conferirOferta(janela.dele, { zeni: 0, coins: 0, items: [], warriorIds: [] })) {
        throw new Error('A outra conta colocou recursos na mesa; envio interrompido para não retirar recursos dela.');
      }
      if (!colocou) {
        if (janela.minhaTravada || !conferirOferta(janela.minha, { zeni: 0, coins: 0, items: [], warriorIds: [] })) {
          throw new Error('A oferta própria já foi alterada; envio interrompido.');
        }
        colocou = true;
        await acao('troca:por', { id: contexto.id, pacote });
      } else {
        if (!conferirOferta(janela.minha, pacote)) throw new Error('A oferta do servidor difere do lote autorizado.');
        if (!janela.minhaTravada && janela.version !== versaoTravada) {
          // O evento de conclusão pode chegar antes do ACK de travar.
          confirmou = true;
          versaoTravada = janela.version;
          await acao('troca:travar', { id: contexto.id, version: janela.version });
        }
      }
      await pausa();
    }
    throw new Error('Tempo de espera da troca esgotado.');
  }

  async function limpar() {
    let avisou = false;
    while (!encerrado) {
      try {
        // Após uma queda, consulta o servidor antes de cancelar ou retomar.
        if (!socket.connected) throw new Error('Sem conexão.');
        const janela = await minha();
        if (janela) {
          if (contexto.convidou && normalizar(janela.comQuem) === normalizar(contexto.nome) &&
              (!contexto.id || contexto.id === janela.id)) {
            contexto.id = janela.id;
            const ack = await pedir('troca:fechar', janela.id);
            if (ack?.ok !== true) throw new Error('Fechamento não confirmado.');
          } else throw new Error('Há outra troca aberta.');
          await pausa();
          continue;
        }
        socket.emit('lobby:sair');
        const { player } = await api.request('/player');
        if (encerrado) return;
        if (!socket.connected) throw new Error('Sem conexão.');
        await atualizar(player);
        await retomar();
        onLog('[TROCA] Caçada retomada no modo anterior.');
        return;
      } catch {
        if (!avisou && !encerrado) {
          avisou = true;
          onLog('[TROCA] Aguardando conexão e confirmação de janela fechada para retomar a caçada.');
        }
        if (!encerrado) await pausa();
      }
    }
  }

  async function executar(nome, receber = false, dinheiro = false) {
    contexto = { nome: nome.trim(), id: null, convidou: false, desconectou: false, abort: new AbortController() };
    let suspendeu = false;
    try {
      verificar();
      if (await minha()) throw new Error('Já existe uma troca aberta. Feche-a antes de usar trade.');
      const { player } = await api.request('/player');
      verificar();
      if (normalizar(typeof player?.trainer === 'string' ? player.trainer : player?.trainer?.name) === normalizar(nome)) throw new Error('Escolha outra conta como destinatária.');
      suspendeu = true;
      await suspender();
      verificar();
      const lobby = await pedir('lobby:auto', { area: 'templo', auraLigada: true });
      verificar();
      if (lobby?.erro || !lobby?.universoId) throw new Error(`Não foi possível entrar no Templo: ${texto(lobby?.erro ?? 'resposta inválida')}`);
      if (receber) {
        await lote({ zeni: 0, coins: 0, items: [], warriorIds: [] }, true);
        onLog('[TROCA] Recebimento concluído; atualizando a conta.');
        return;
      }
      const enviados = new Set();
      const itensEnviados = new Set();
      const personagensEnviados = new Set();
      let saldoEsperado = null;
      let lotes = 0;
      while (true) {
        const { player: atual, pacote } = await carregarPacote(api, { dinheiro });
        verificar();
        await atualizar(atual);
        // Um inventário/saldo atrasado não pode fazer o próximo lote consumir a reserva.
        if ((saldoEsperado && (atual.zeni !== saldoEsperado.zeni || atual.dragonCoins !== saldoEsperado.coins)) ||
            (!dinheiro && atual.inventory.some(i => i.qty > 0 && itensEnviados.has(i.id))) ||
            pacote.warriorIds.some(id => personagensEnviados.has(id))) {
          throw new Error('Saldo ou inventário ainda não confirma o envio anterior; o lote não será repetido.');
        }
        if (pacoteVazio(pacote)) {
          onLog(`[TROCA] Envio finalizado: ${lotes} lote(s). ${dinheiro ? 'Itens, personagens e reserva de zeni preservados.' : 'Cápsulas, cura/revive, equipe, zeni e Dragon Coins preservados.'}`);
          break;
        }
        const assinatura = JSON.stringify(pacote);
        if (enviados.has(assinatura)) throw new Error('O inventário não mudou após a conclusão; o lote não será repetido.');
        enviados.add(assinatura);
        if (await minha()) throw new Error('Uma janela de troca já está aberta.');
        await lote(pacote);
        saldoEsperado = dinheiro ? { zeni: atual.zeni - pacote.zeni, coins: atual.dragonCoins - pacote.coins } : null;
        pacote.items.forEach(item => itensEnviados.add(item.defId));
        pacote.warriorIds.forEach(id => personagensEnviados.add(id));
        lotes++;
        onLog(`[TROCA] Lote ${lotes} concluído; atualizando inventário e saldos.`);
      }
    } catch (e) {
      if (!encerrado) onLog(`[TROCA] ${texto(e.message)}`);
    } finally {
      try { if (suspendeu && !encerrado) await limpar(); }
      finally { contexto = null; }
    }
  }

  return {
    get ativa() { return tarefa !== null; },
    iniciar(nome, { receber = false, dinheiro = false } = {}) {
      if (encerrado) return Promise.resolve();
      if (tarefa) { onLog('[TROCA] Já existe um envio em andamento.'); return tarefa; }
      if (!nome?.trim()) { onLog(`[TROCA] Uso: ${receber ? 'trade-r' : dinheiro ? 'trade-money' : 'trade'} {nome da conta}`); return Promise.resolve(); }
      tarefa = executar(nome, receber, dinheiro).finally(() => { tarefa = null; });
      return tarefa;
    },
    parar() {
      encerrado = true;
      contexto?.abort.abort();
      if (socket.connected && contexto?.id) socket.emit('troca:fechar', contexto.id, () => {});
      if (contexto) socket.emit('lobby:sair');
      socket.off('troca:estado', mudou);
      socket.off('troca:fim', terminou);
      socket.off('disconnect', desconectou);
    }
  };
}
