// Só altera os dois interruptores de auto-captura nativa, preservando cura/revive.
export async function preparar(api, { assumir = false, onLog = () => {} } = {}) {
  await api.request('/auth/me');
  if (assumir) await api.request('/session/claim', 'POST', {});
  const response = await api.request('/player');
  if (!response?.player) throw new Error('Personagem não encontrado. Crie-o no site oficial.');
  const helper = response.player.autoHelper;
  if (!helper || typeof helper.autoCatch !== 'boolean' || typeof helper.autoCatchSpirit !== 'boolean') {
    throw new Error('Configuração nativa de captura não reconhecida. Configure e salve o menu Auto no jogo oficial antes de usar este cliente.');
  }
  if (helper.autoCatch || helper.autoCatchSpirit) {
    await api.request('/autohelper', 'PUT', { ...helper, autoCatch: false, autoCatchSpirit: false });
    onLog('Auto-captura nativa desativada; as regras de captura-regra deste cliente controlam os lançamentos.');
  }
  const player = response.player;
  if (helper.reviveId === 'none') onLog('[CAÇADA] Auto-revive está desligado. Se a equipe cair, o cliente visita o Médico, repõe poções médias até 100 e retoma.');
  const warrior = player.activeWarriorId ? player.box?.find(w => w?.id === player.activeWarriorId) : null;
  return {
    inventory: player.inventory,
    perfil: {
      contaNome: typeof player.trainer === 'string' ? player.trainer : player.trainer?.name ?? null,
      contaNivel: player.accountLevel,
      personagemAtual: warrior ? { id: warrior.id, nome: warrior.name ?? warrior.speciesId, nivel: warrior.level } : null
    }
  };
}
