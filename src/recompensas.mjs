import referencia from '../data/saga-referencia.json' with { type: 'json' };

// Referência extraída do JavaScript público em tmp/analysis/shared-atual.js:
// níveis, pontos, máscaras de resgate e níveis com escolha de Bilhete Budokai.

const RACA_BILHETE = 'earthling'; // Primeira opção de raça do Bilhete Budokai.
const dia = timestamp => Math.floor((timestamp - 3 * 3600000) / 86400000);

export function pendentesSaga(estado) {
  if (!estado || !Number.isFinite(estado.pontos) || estado.pontos < 0 ||
      !Number.isInteger(estado.resgFree) || !Number.isInteger(estado.resgPremium) ||
      typeof estado.premium !== 'boolean') throw new Error('Estado do Saga Pass incompatível.');
  const itens = [];
  const nivel = Math.min(referencia.niveis, Math.floor(estado.pontos / referencia.pontosPorNivel));
  for (let n = 1; n <= nivel; n++) {
    const bit = 1 << (n - 1);
    if (!(estado.resgFree & bit)) itens.push({ nivel: n, trilha: 'free' });
    if (estado.premium && !(estado.resgPremium & bit)) itens.push({ nivel: n, trilha: 'premium' });
  }
  return itens;
}

// Uma consulta por minuto, sem sobrepor ciclos nem repetir resgates de resultado incerto.
// Cada ciclo consulta o estado salvo antes de decidir o que ainda pode ser resgatado.
export function criarColeta({ api, onLog = () => {}, disponivel = () => true, now = Date.now }) {
  let parado = false;
  let proxima = -Infinity;
  let tarefa = null;
  const avisados = new Set();
  const pode = () => !parado && disponivel();
  async function diaria() {
    const horario = await api.request('/health/live');
    if (!pode()) return;
    if (!Number.isFinite(horario?.agora)) throw new Error('Horário do servidor indisponível.');
    const { player } = await api.request('/player');
    if (!pode()) return;
    if (!player) throw new Error('Estado da conta indisponível.');
    // O calendário diário é exclusivo de contas com VIP ativo no jogo oficial.
    if (!(player.vipUntil > horario.agora)) return;
    const claimed = player.dailyClaimedAt;
    if (claimed != null && (!Number.isFinite(claimed) || claimed < 0)) throw new Error('Estado da recompensa diária incompatível.');
    if (claimed && (claimed >= horario.agora || dia(claimed) === dia(horario.agora))) return;
    await api.request('/daily/claim', 'POST', {});
    if (!parado) onLog('[RECOMPENSAS] Recompensa diária coletada.');
  }
  async function saga() {
    const dto = await api.request('/saga');
    if (!pode()) return;
    const sagas = [];
    if (dto?.sagaId && !dto.previa) sagas.push({ sagaId: dto.sagaId, estado: dto.estado });
    if (dto?.anterior?.sagaId) sagas.push(dto.anterior);
    for (const atual of sagas) {
      const catalogo = referencia.sagas.find(s => s.id === atual.sagaId);
      if (!catalogo) {
        if (!avisados.has(atual.sagaId)) {
          avisados.add(atual.sagaId);
          onLog(`[RECOMPENSAS] Saga ${atual.sagaId} sem referência local; atualize o cliente para coletá-la.`);
        }
        continue;
      }
      for (const premio of pendentesSaga(atual.estado)) {
        if (!pode()) return;
        const bilhete = catalogo.bilhetes.some(b => b.nivel === premio.nivel && b.trilha === premio.trilha);
        await api.request('/saga/resgatar', 'POST', { sagaId: atual.sagaId, ...premio, ...(bilhete ? { raca: RACA_BILHETE } : {}) });
        if (!parado) onLog(`[RECOMPENSAS] ${atual.sagaId}: nível ${premio.nivel} (${premio.trilha}) coletado.`);
      }
    }
  }
  return {
    get pendente() { return tarefa; },
    verificar() {
      if (!pode() || tarefa || now() < proxima) return tarefa;
      proxima = now() + 60000;
      tarefa = (async () => {
        for (const [nome, coletar] of [['diária', diaria], ['Saga Pass', saga]]) {
          if (!pode()) break;
          try { await coletar(); }
          catch { if (!parado) onLog(`[RECOMPENSAS] Falha ao verificar/coletar ${nome}; nova consulta em 60 s.`); }
        }
      })().finally(() => { tarefa = null; });
      return tarefa;
    },
    parar() { parado = true; }
  };
}
