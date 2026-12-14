// Deltas confirmados pelo servidor. Inventário não é usado para adivinhar drops.
export class Rendimento {
  constructor(now = Date.now) {
    this.now = now;
    this.inicio = null;
    this.ultimoPacote = null;
    this.abates = 0;
    this.itens = 0;
    this.esferasShenlong = 0;
    this.temAbates = false;
    this.temItens = false;
    this.drops = new Map();
  }
  registrar(packet) {
    if (this.inicio === null) this.inicio = this.now();
    const snap = packet.snapshot;
    const chave = `${snap.mapId}:${snap.serverNow}:${snap.tiques ?? ''}`;
    if (chave === this.ultimoPacote) return;
    this.ultimoPacote = chave;
    // session é um delta por pacote no protocolo, não um total acumulado.
    const session = packet.session;
    if (!session || typeof session !== 'object') return;
    if (Number.isFinite(session.defeated) && session.defeated >= 0) {
      this.temAbates = true;
      this.abates += session.defeated;
    }
    if (session.drops && typeof session.drops === 'object' && !Array.isArray(session.drops)) {
      this.temItens = true;
      for (const [id, drop] of Object.entries(session.drops)) {
        if (!Number.isFinite(drop?.qty) || drop.qty <= 0) continue;
        this.itens += drop.qty;
        if (/^db-[1-7]$/.test(id)) this.esferasShenlong += drop.qty;
        let entry = this.drops.get(id);
        if (!entry && this.drops.size < 512) {
          entry = { id, nome: typeof drop.name === 'string' ? drop.name.slice(0, 100) : id, quantidade: 0 };
          this.drops.set(id, entry);
        }
        if (entry) entry.quantidade += drop.qty;
      }
    }
  }
  status() {
    const segundos = this.inicio === null ? 0 : Math.max(0, (this.now() - this.inicio) / 1000);
    const taxa = valor => segundos >= 60 ? valor * 3600 / segundos : null;
    return {
      tempoSessaoSegundos: Math.floor(segundos),
      abates: this.temAbates ? this.abates : null,
      itens: this.temItens ? this.itens : null,
      abatesHora: this.temAbates ? taxa(this.abates) : null,
      itensHora: this.temItens ? taxa(this.itens) : null,
      esferasShenlong: this.temItens ? this.esferasShenlong : null,
      esferasShenlongHora: this.temItens ? taxa(this.esferasShenlong) : null
    };
  }
  detalhar() {
    const segundos = this.inicio === null ? 0 : Math.max(0, (this.now() - this.inicio) / 1000);
    return [...this.drops.values()].map(item => ({
      ...item, porHora: segundos >= 60 ? item.quantidade * 3600 / segundos : null
    })).sort((a, b) => b.quantidade - a.quantidade || a.nome.localeCompare(b.nome));
  }
}
