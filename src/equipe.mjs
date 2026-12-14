import { formatarRaridade } from './logs.mjs';
const normalizar = s => String(s ?? '').trim().toLocaleLowerCase('pt-BR');
const idEquipe = w => typeof w === 'string' ? w : w?.warriorId ?? w?.id ?? w?.warrior?.id;

export async function carregarPersonagens(api) {
  const warriors = [];
  const vistos = new Set();
  let paginas;
  for (let page = 1; ; page++) {
    const result = await api.request(`/box?page=${page}`);
    if (!Array.isArray(result?.warriors) || !Number.isSafeInteger(result.pages) || result.pages < 0 || result.pages > 10000 ||
        (result.pages === 0 && result.warriors.length) || (result.pages > 0 && page > result.pages) ||
        (paginas !== undefined && paginas !== result.pages)) throw new Error('Paginação dos personagens incompatível.');
    paginas = result.pages;
    for (const w of result.warriors) {
      if (typeof w?.id !== 'string' || vistos.has(w.id)) throw new Error('Personagem inválido ou repetido na paginação.');
      vistos.add(w.id);
      warriors.push(w);
    }
    if (page >= paginas) return warriors;
  }
}

export async function executarEquipe(api, comando, alvo, { onLog, atualizar, ativo = () => true }) {
  if (!['ls-t', 'ls-p', 'e-q', 'u-q', 's-p'].includes(comando)) throw new Error('Comando de equipe inválido.');
  const consulta = comando.startsWith('ls-');
  if ((!consulta && !alvo?.trim()) || (consulta && alvo?.trim())) throw new Error(`Uso: ${comando}${consulta ? '' : ' ID ou NOME'}`);
  const { player } = await api.request('/player');
  if (!Array.isArray(player?.team)) throw new Error('Equipe indisponível.');
  const equipe = new Set(player.team.map(idEquipe).filter(Boolean));
  const warriors = await carregarPersonagens(api);
  if (consulta) {
    const lista = comando === 'ls-t' ? warriors.filter(w => equipe.has(w.id)) : warriors;
    onLog(`[EQUIPE] ${lista.length} personagem(ns) ${comando === 'ls-t' ? 'na equipe' : 'na conta'}.`);
    for (const w of lista) onLog(`[PERSONAGEM] ${w.id} | ${w.name ?? w.speciesId ?? '?'} | Lv.${w.level ?? '?'} | Raridade: ${formatarRaridade(w.quality)}${equipe.has(w.id) ? ' | equipe' : ''}${w.id === player.activeWarriorId ? ' | principal' : ''}`);
    return;
  }
  const matches = warriors.filter(w => normalizar(w.name ?? w.speciesId) === normalizar(alvo));
  const warrior = warriors.find(w => w.id === alvo.trim()) ?? (matches.length === 1 ? matches[0] : null);
  if (!warrior) throw new Error(matches.length > 1 ? 'Nome ambíguo. Use o ID exibido por ls-p.' : 'Personagem não encontrado. Use ls-p para consultar os IDs.');
  const rota = { 'e-q': 'add', 'u-q': 'remove', 's-p': 'active' }[comando];
  if (!ativo()) throw new Error('Cliente encerrado antes da alteração da equipe.');
  const result = await api.request(`/team/${rota}`, 'POST', { warriorId: warrior.id });
  if (!result?.player) throw new Error('Servidor não confirmou a atualização da equipe. Consulte ls-t.');
  if (!ativo()) return;
  await atualizar(result.player);
  onLog(`[EQUIPE] ${warrior.name ?? warrior.speciesId ?? warrior.id}: ${ { 'e-q': 'equipado', 'u-q': 'desequipado', 's-p': 'selecionado como principal' }[comando]}.`);
}
