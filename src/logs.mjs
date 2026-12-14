const nomesCapsula = { 'cap-comum': 'Comum', 'cap-media': 'Média', 'cap-grande': 'Grande', 'cap-lendaria': 'Lendária' };
const nomesRaridade = { common: 'Comum', uncommon: 'Incomum', rare: 'Rara', epic: 'Épica', legendary: 'Lendária', mythic: 'Mítica', ancient: 'Ancestral', divine: 'Divina' };
export const formatarRaridade = valor => nomesRaridade[valor] ?? texto(valor, 'desconhecida');
const texto = (value, fallback = '?') => typeof value === 'string' && value.trim() ? value.replace(/[\r\n\u001b]/g, ' ').slice(0, 80) : fallback;
const nivel = value => Number.isInteger(value) && value > 0 ? value : '?';
const tipo = alvo => [alvo.spirit && 'Spirit', alvo.isBoss && 'Boss'].filter(Boolean).join(' + ') || 'Alvo';
const numeroTaxa = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 });

export function formatarTaxa(valor) {
  if (!Number.isFinite(valor) || valor < 0) return '?';
  if (valor > 0 && valor < 0.01) return '<0,01';
  return numeroTaxa.format(valor);
}

export function formatarStatus(status, { ramMB, mapaNome } = {}) {
  const personagem = status.personagemAtual;
  const estado = !status.conectado ? 'desconectado' : !status.cacada ? 'aguardando caçada' : status.timeCaido ? 'time caído' : 'caçando';
  const filtros = [status.capturaBoss && 'Boss', status.capturaSpirit && 'Spirit'].filter(Boolean);
  const modo = status.capturaBoss === false && status.capturaSpirit === false ? 'sem capturas' : `${status.automatico ? 'captura ON' : 'captura PAUSADA'}${filtros.length ? ` (${filtros.join(' + ')})` : ''}`;
  const atividade = `Farm: ${status.lastMap ? 'upar/maior mapa' : status.farmEsferas ? 'esferas/diário' : 'mapa fixo'}`;
  const estoque = Number.isFinite(status.estoque) ? status.estoque : '?';
  const numero = n => Number.isFinite(n) ? n : '?';
  return `[STATUS] Conta ${texto(status.contaNome)} Lv.${nivel(status.contaNivel)} | ` +
    `Ativo: ${personagem ? `${texto(personagem.nome)} Lv.${nivel(personagem.nivel)}` : 'nenhum'} | ` +
    `${estado}; ${modo} | ${atividade} | Mapa: ${texto(mapaNome, status.mapa)} | ` +
    `Cápsula ${texto(nomesCapsula[status.capsula], status.capsula)}: ${estoque} | ` +
    `Envios: ${status.enviados} / capturados: ${status.capturados} / escapou: ${status.falhas} | ` +
    `Abates: ${numero(status.abates)} (${formatarTaxa(status.abatesHora)}/h) | Itens: ${numero(status.itens)} (${formatarTaxa(status.itensHora)}/h) | ` +
    `Esferas Shenlong: ${numero(status.esferasShenlong)} (${formatarTaxa(status.esferasShenlongHora)}/h) | ` +
    `Pendência: ${status.pendente ? 'sim' : 'não'} | Dados: ${status.ultimoTickMs == null ? 'aguardando' : `${Math.round(status.ultimoTickMs / 1000)} s`} | RAM: ${Number.isFinite(ramMB) ? ramMB : '?'} MB` +
    (status.motivo ? ` | Motivo: ${texto(status.motivo)}` : '');
}

export function formatarLancamento(alvo, capsuleId) {
  return `[CAPTURA] LANÇANDO | ${tipo(alvo)}: ${texto(alvo.name)} Lv.${nivel(alvo.level)} | ` +
    `Cápsula ${texto(nomesCapsula[capsuleId], capsuleId)} | ID: ${texto(alvo.id)}`;
}

export function formatarDrops(status, itens) {
  const tempo = `${Math.floor((status.tempoSessaoSegundos ?? 0) / 60)} min`;
  if (status.itens === null || status.itens === undefined) return ['[DROPS] O servidor ainda não enviou os contadores de loot desta sessão.'];
  if (!itens.length) return [`[DROPS] Nenhum item recebido nesta sessão (${tempo}).`];
  const linhas = [...itens]
    .sort((a, b) => texto(a.nome).localeCompare(texto(b.nome), 'pt-BR', { sensitivity: 'base', numeric: true }))
    .map(item => [texto(item.nome).replace(/\t/g, ' '), String(item.quantidade), item.porHora == null ? 'aguardando 1 min' : `${formatarTaxa(item.porHora)}/h`]);
  const cabecalho = ['Nome', 'Quantidade', 'Por hora'];
  const larguras = cabecalho.map((titulo, coluna) => Math.max(titulo.length, ...linhas.map(linha => linha[coluna].length)));
  const borda = (esquerda, meio, direita) => esquerda + larguras.map(largura => '─'.repeat(largura + 2)).join(meio) + direita;
  const linha = (valores, titulo = false) => '│ ' + valores.map((valor, coluna) =>
    coluna === 0 || titulo ? valor.padEnd(larguras[coluna]) : valor.padStart(larguras[coluna])).join(' │ ') + ' │';
  return [
    `[DROPS] Sessão de ${tempo}; total recebido: ${status.itens}. Taxas incluem pausas e reconexões.`,
    borda('┌', '┬', '┐'),
    linha(cabecalho, true),
    borda('├', '┼', '┤'),
    ...linhas.map(valores => linha(valores)),
    borda('└', '┴', '┘')
  ];
}

export function formatarResultado(evento, alvo, capsuleId, duracaoMs) {
  const capturado = evento.kind === 'captured';
  const raridade = evento.warrior?.quality;
  return `[CAPTURA] ${capturado ? 'CAPTURADO' : 'ESCAPOU'} | ${tipo(alvo)}: ${texto(alvo.name)} | ` +
    `Cápsula ${texto(nomesCapsula[capsuleId], capsuleId)}` +
    (capturado && raridade ? ` | Raridade: ${texto(nomesRaridade[raridade], raridade)}` : '') +
    ` | ${Math.max(0, Math.round(duracaoMs))} ms | ID: ${texto(alvo.id)}`;
}
