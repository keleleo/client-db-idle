// Regra pública do jogo: caçada diária definida por dia UTC e nível da conta.
// Este módulo usa só dados do catálogo; não carrega Angular ou o motor do jogo.
const DIA_MS = 86400000;
export const UNIVERSOS = [7, 6, 11, 12];

export function dimensoes(mapas) {
  const teto = Math.max(...mapas.map(m => m.nivelMaximo));
  if (!Number.isFinite(teto) || teto < 1) throw new Error('Catálogo sem faixas de nível. Atualize o catálogo antes de farmar esferas.');
  const result = [];
  for (const universo of UNIVERSOS) {
    const previous = result.at(-1);
    const minimo = previous ? Math.ceil((previous.nivelMinimo + teto - 1) / 100) * 100 : 1;
    result.push({ universo, nivelMinimo: minimo });
  }
  return result;
}

export function expandirMapas(mapas) {
  return dimensoes(mapas).flatMap(dim => mapas.map(m => ({
    ...m,
    id: dim.universo === 7 ? m.id : `${m.id}-u${dim.universo}`,
    nome: dim.universo === 7 ? m.nome : `${m.nome} (Universo ${dim.universo})`,
    universo: dim.universo,
    nivelMinimo: m.nivelMinimo + dim.nivelMinimo - 1,
    nivelMaximo: m.nivelMaximo + dim.nivelMinimo - 1
  })));
}

export function mapasDisponiveis(nivel, mapas) {
  if (!Number.isInteger(nivel) || nivel < 1) throw new Error('Nível da conta indisponível para escolher o mapa.');
  // A ordem universo -> catálogo é parte do sorteio: não ordenar por nome ou ID.
  return expandirMapas(mapas).filter(m => nivel >= m.nivelMinimo);
}

function primeiroSorteio(seed) {
  const state = ((seed >>> 0) + 1831565813) >>> 0;
  let n = Math.imul(state ^ state >>> 15, state | 1);
  n ^= n + Math.imul(n ^ n >>> 7, n | 61);
  return ((n ^ n >>> 14) >>> 0) / 4294967296;
}

export function mapaDiario(nivel, agora, mapas) {
  if (!Number.isFinite(agora) || agora < 0) throw new Error('Horário do servidor inválido.');
  const candidatos = mapasDisponiveis(nivel, mapas);
  if (!candidatos.length) throw new Error('Nenhum mapa diário disponível para esta conta.');
  const dia = Math.floor(agora / DIA_MS);
  const mapa = candidatos[Math.floor(primeiroSorteio(dia + 1) * candidatos.length)];
  return { ...mapa, bonusDiario: 2, diaUtc: dia, proximaTrocaEm: (dia + 1) * DIA_MS };
}

export function criarSeletorDiario(mapas) {
  const ultimoMapa = criarSeletorUltimoMapa(mapas);
  let assinatura;
  let resultado;
  return ({ nivel, agora, requisitos = new Map() }) => {
    const chave = `${nivel}:${Math.floor(agora / DIA_MS)}`;
    if (chave !== assinatura) {
      resultado = mapaDiario(nivel, agora, mapas);
      assinatura = chave;
    }
    // Não altere os candidatos do sorteio: isso escolheria outro bônus diário.
    // Enquanto o diário estiver bloqueado, avance no maior mapa acessível.
    if (nivel < (requisitos.get(resultado.id) ?? resultado.nivelMinimo)) {
      return { ...ultimoMapa({ nivel, requisitos }), farmLevel: true };
    }
    return resultado;
  };
}

export function criarSeletorUltimoMapa(mapas) {
  return ({ nivel, requisitos = new Map() }) => {
    const candidatos = mapasDisponiveis(nivel, mapas)
      .map(mapa => ({ ...mapa, nivelMinimo: Math.max(mapa.nivelMinimo, requisitos.get(mapa.id) ?? 0) }))
      .filter(mapa => nivel >= mapa.nivelMinimo);
    const resultado = candidatos.reduce((maior, mapa) => !maior || mapa.nivelMinimo > maior.nivelMinimo ? mapa : maior, null);
    if (!resultado) throw new Error('Nenhum mapa disponível para esta conta.');
    return resultado;
  };
}
