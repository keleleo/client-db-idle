// Protocolo do cliente oficial: medic/heal e shop/buy usam POST.
export const LIMITE_POCOES = 100;
export const PRECO_POCAO_MEDIA = 200;

export async function recuperarEquipe(api, { onLog = () => {}, ativo = () => true } = {}) {
  const request = (...args) => {
    if (!ativo()) throw new Error('Recuperação cancelada.');
    return api.request(...args);
  };
  await request('/medic/heal', 'POST', {});
  onLog('[RECUPERAÇÃO] Equipe reanimada no Médico.');
  // Consulta após parar a hunt: usa estoque e saldo persistidos, não os ticks.
  const { player } = await request('/player');
  if (!Array.isArray(player?.inventory) || !Number.isSafeInteger(player.zeni) || player.zeni < 0) {
    throw new Error('Saldo ou inventário indisponível para repor poções.');
  }
  const estoque = player.inventory.filter(i => i.id === 'pot-m');
  if (estoque.length > 1 || estoque.some(i => !Number.isSafeInteger(i.qty) || i.qty < 0)) {
    throw new Error('Quantidade de poções médias inválida.');
  }
  const quantidade = estoque[0]?.qty ?? 0;
  const comprar = Math.min(Math.max(0, LIMITE_POCOES - quantidade), Math.floor(player.zeni / PRECO_POCAO_MEDIA));
  if (comprar > 0) {
    await request('/shop/buy', 'POST', { defId: 'pot-m', qty: comprar });
    onLog(`[RECUPERAÇÃO] Compradas ${comprar} poções médias; estoque previsto: ${quantidade + comprar} (alvo: ${LIMITE_POCOES}).`);
  } else onLog(`[RECUPERAÇÃO] Sem compra de poções: estoque ${quantidade}; ${quantidade >= LIMITE_POCOES ? 'limite atingido' : 'zeni insuficiente'}.`);
  const helper = player.autoHelper;
  if (!helper || typeof helper.autoCatch !== 'boolean' || typeof helper.autoCatchSpirit !== 'boolean') {
    throw new Error('Configuração de cura automática não reconhecida.');
  }
  // Preserva revive e limiar de cura; a captura continua controlada pelo client.
  if (helper.potionId !== 'pot-m') {
    await request('/autohelper', 'PUT', { ...helper, potionId: 'pot-m', autoCatch: false, autoCatchSpirit: false });
    onLog('[RECUPERAÇÃO] Cura automática configurada para poção média.');
  }
  const atualizado = await request('/player');
  if (!atualizado?.player) throw new Error('Não foi possível confirmar a recuperação.');
  return atualizado.player;
}
