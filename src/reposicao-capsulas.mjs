import { CAPSULAS } from './captura.mjs';

export function criarReposicaoCapsulas({ api, state, disponivel, now = Date.now, onLog = () => {} }) {
  let pendente = null;
  const proximas = new Map();
  function verificar() {
    const id = state.capsuleId;
    if (pendente || !disponivel() || !state.automatico || state.down || state.pending || state.stock !== 0 ||
        !CAPSULAS.includes(id) || now() < (proximas.get(id) ?? -Infinity)) return pendente;
    const ativo = () => disponivel() && state.automatico && state.capsuleId === id;
    proximas.set(id, now() + 60000);
    pendente = (async () => {
      // Confere o estoque persistido antes de gastar e evita repetir uma compra
      // aceita cujo ACK HTTP tenha sido perdido.
      const { player } = await api.request('/player');
      if (!ativo()) return;
      if (!Array.isArray(player?.inventory)) throw new Error('Estoque indisponível.');
      const items = player.inventory.filter(item => item.id === id);
      if (items.length > 1 || items.some(item => !Number.isSafeInteger(item.qty) || item.qty < 0)) throw new Error('Estoque inválido.');
      state.inventory(player.inventory);
      if (state.stock > 0 || state.pending || !ativo()) return;
      await api.request('/shop/buy', 'POST', { defId: id, qty: 500 });
      if (state.capsulaEsgotada === id) state.capsulaEsgotada = null;
      onLog(`[CÁPSULAS] Compradas 500 unidades de ${id}.`);
      const atualizado = await api.request('/player');
      if (ativo() && Array.isArray(atualizado?.player?.inventory)) state.inventory(atualizado.player.inventory);
      proximas.delete(id);
    })().catch(() => {
      onLog(`[CÁPSULAS] Não foi possível repor ${id}. Nova tentativa em pelo menos 60 s enquanto a captura estiver ativa.`);
    }).finally(() => { pendente = null; });
    return pendente;
  }
  return { verificar, get pendente() { return pendente; } };
}
