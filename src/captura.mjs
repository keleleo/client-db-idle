// Estado mínimo: não guarda personagens capturados, inventário completo ou histórico.
import { formatarResultado } from './logs.mjs';
import { Rendimento } from './rendimento.mjs';
export const CAPSULAS = ['cap-comum', 'cap-media', 'cap-grande', 'cap-lendaria'];
export function decodeTick(payload) {
  if (typeof payload === 'string') return JSON.parse(payload);
  if (payload instanceof ArrayBuffer) payload = Buffer.from(payload);
  if (ArrayBuffer.isView(payload)) {
    if (payload.byteLength > 2 * 1024 * 1024) throw new Error('Pacote de caçada maior que o esperado.');
    return JSON.parse(Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength).toString('utf8'));
  }
  return payload;
}

export class Captura {
  constructor({ mapId, capsuleId = 'cap-grande', automatico = true, capBoss = false, capSpirit = false, now = Date.now, onLog = () => {} }) {
    if (!mapId || typeof mapId !== 'string') throw new Error('Informe o mapa.');
    if (!CAPSULAS.includes(capsuleId)) throw new Error('Cápsula inválida.');
    Object.assign(this, { mapId, capsuleId, now, onLog });
    this.capBoss = capBoss === true;
    this.capSpirit = capSpirit === true;
    this.automatico = automatico && (this.capBoss || this.capSpirit);
    this.enemies = new Map();
    this.attempts = new Map();
    this.pending = null;
    this.offset = 0;
    this.lastTick = -Infinity;
    this.lastSend = -Infinity;
    this.connected = false;
    this.started = false;
    this.down = false;
    this.stock = null;
    this.stats = { enviados: 0, capturados: 0, falhas: 0, ticks: 0 };
    this.reason = null;
    this.contaNome = null;
    this.contaNivel = null;
    this.personagemAtual = null;
    this.rendimento = new Rendimento(now);
  }
  perfil({ contaNome, contaNivel, personagemAtual } = {}) {
    this.contaNome = typeof contaNome === 'string' ? contaNome : null;
    if (Number.isInteger(contaNivel) && contaNivel > 0) this.contaNivel = contaNivel;
    this.personagem(personagemAtual);
  }
  personagem(value) {
    this.personagemAtual = value ? {
      id: value.id, nome: value.nome ?? value.name ?? value.speciesId ?? null,
      nivel: Number.isInteger(value.nivel ?? value.level) && (value.nivel ?? value.level) > 0 ? (value.nivel ?? value.level) : null
    } : null;
  }
  pause(reason) {
    this.automatico = false;
    this.reason = reason;
    this.onLog(reason);
  }
  resume() {
    if (!this.capBoss && !this.capSpirit) return false;
    this.automatico = true;
    this.reason = null;
    return true;
  }
  mudarMapa(id) {
    this.mapId = id;
    this.started = false;
    this.enemies.clear();
    this.lastTick = -Infinity;
    this.pending = null;
    this.down = false;
  }
  disconnect() {
    this.connected = false;
    this.started = false;
    this.enemies.clear();
    this.lastTick = -Infinity;
    // Não repete uma captura cujo resultado pode ter sido perdido na queda.
    this.pending = null;
  }
  inventory(items) {
    if (this.capsulaEsgotada === this.capsuleId) { this.stock = 0; return; }
    if (!Array.isArray(items)) return;
    const item = items.find(i => i.id === this.capsuleId);
    this.stock = item ? Number(item.qty) : 0;
    if (!Number.isFinite(this.stock)) this.stock = null;
  }
  tick(raw) {
    const packet = decodeTick(raw);
    const snap = packet?.snapshot;
    if (!snap || snap.mapId !== this.mapId) return false;
    if (!Array.isArray(snap.enemies) || snap.enemies.length > 5000 || !Number.isFinite(snap.serverNow)) {
      throw new Error('Formato de snapshot incompatível.');
    }
    this.offset = snap.serverNow - this.now();
    this.lastTick = this.now();
    this.stats.ticks++;
    this.rendimento.registrar(packet);
    if (Number.isInteger(packet.delta?.accountLevel) && packet.delta.accountLevel > 0) this.contaNivel = packet.delta.accountLevel;
    if (Array.isArray(snap.team)) {
      this.personagem(snap.team.find(w => w.active === true));
    } else if (this.personagemAtual) {
      const update = packet.delta?.team?.find(w => w.id === this.personagemAtual.id) ??
        (packet.delta?.active?.id === this.personagemAtual.id ? packet.delta.active : null);
      if (update) this.personagem({ ...this.personagemAtual, ...update, nome: update.name ?? this.personagemAtual.nome, nivel: update.level ?? this.personagemAtual.nivel });
    }
    const down = packet.downMsLeft != null || snap.allDown === true;
    if (down && !this.down) this.onLog('[CAÇADA] Time caído: abates e drops ficam parados até a recuperação. Verifique cura, revive e dificuldade do mapa.');
    if (!down && this.down) this.onLog('[CAÇADA] Time recuperado; aguardando novos abates.');
    this.down = down;
    const next = new Map();
    for (const rawEnemy of snap.enemies) {
      if (typeof rawEnemy.id !== 'string') continue;
      const previous = rawEnemy.speciesId === undefined ? this.enemies.get(rawEnemy.id) : null;
      // Os pacotes compactos só têm ID/HP/posição. Nunca adivinha Spirit/boss.
      if (rawEnemy.speciesId === undefined && !previous) continue;
      next.set(rawEnemy.id, {
        id: rawEnemy.id,
        speciesId: rawEnemy.speciesId ?? previous?.speciesId,
        name: rawEnemy.name ?? previous?.name ?? rawEnemy.id,
        level: rawEnemy.level ?? previous?.level ?? null,
        spirit: rawEnemy.spirit ?? previous?.spirit ?? false,
        isBoss: rawEnemy.isBoss ?? previous?.isBoss ?? false,
        alive: rawEnemy.alive !== false,
        downedUntil: rawEnemy.downedUntil ?? 0
      });
    }
    this.enemies = next;
    this.inventory(packet.delta?.inventory);
    for (const event of packet.events ?? []) {
      if (event.kind !== 'captured' && event.kind !== 'captureFail') continue;
      if (!this.pending || event.enemyId !== this.pending.id) continue;
      if (event.kind === 'captured') this.stats.capturados++;
      else this.stats.falhas++;
      if (event.kind === 'captured') this.onLog(formatarResultado(event, this.pending, this.capsuleId, this.now() - this.pending.time));
      this.pending = null;
    }
    const serverNow = this.now() + this.offset;
    for (const [key, until] of this.attempts) if (until < serverNow - 60000) this.attempts.delete(key);
    return true;
  }
  eligible() {
    const serverNow = this.now() + this.offset;
    return [...this.enemies.values()].filter(e =>
      !e.alive && Number.isFinite(e.downedUntil) && e.downedUntil > serverNow + 500 &&
      (this.capAll || (this.capSpirit && e.spirit === true) || (this.capBoss && e.isBoss === true))
    ).sort((a, b) => a.downedUntil - b.downedUntil);
  }
  pump(send) {
    if (this.pending) {
      if (this.now() - this.pending.time > 12000) {
        this.pending = null;
        this.pause('Captura pausada: o servidor não confirmou a última tentativa.');
      }
      return;
    }
    if (!this.automatico || !this.connected || !this.started || this.down ||
        this.now() - this.lastTick > 2500 || this.now() - this.lastSend < 1200) return;
    const target = this.eligible().find(e => !this.attempts.has(`${e.id}:${e.downedUntil}`));
    if (!target) return;
    if (this.stock === 0) {
      if (!this.reporCapsulas) this.pause(`Captura pausada: sem estoque de ${this.capsuleId}.`);
      return;
    }
    if (this.attempts.size >= 10000) {
      this.pause('Captura pausada: limite de proteção de tentativas atingido.');
      return;
    }
    const pending = { id: target.id, name: target.name, spirit: target.spirit, isBoss: target.isBoss, time: this.now() };
    this.pending = pending;
    this.lastSend = this.now();
    this.attempts.set(`${target.id}:${target.downedUntil}`, target.downedUntil);
    this.stats.enviados++;
    try {
      send({ enemyId: target.id, capsuleId: this.capsuleId }, (error, ack) => {
        if (this.pending !== pending) return; // Resposta antiga ou evento recebido antes do ACK.
        if (error || ack?.ok !== true) {
          this.pending = null;
          if (!error && this.reporCapsulas && /voc[eê] n[aã]o tem essa c[aá]psula/iu.test(String(ack?.error ?? ''))) {
            this.stock = 0;
            this.capsulaEsgotada = this.capsuleId;
            this.attempts.delete(`${target.id}:${target.downedUntil}`);
            return;
          }
          this.pause(error ? 'Captura pausada: sem ACK do servidor.' : `Captura recusada: ${String(ack?.error ?? 'resposta inválida')}`);
        } else if (Number.isSafeInteger(this.stock) && this.stock > 0) {
          this.stock--;
        }
        // ok=true significa tentativa aceita; o resultado vem no hunt:tick.
      });
    } catch {
      this.pending = null;
      this.pause('Captura pausada: falha ao enviar.');
    }
  }
  status() {
    return {
      conectado: this.connected, cacada: this.started, automatico: this.automatico,
      capturaBoss: this.capBoss, capturaSpirit: this.capSpirit,
      farmEsferas: this.farmEsferas === true,
      lastMap: this.lastMap === true,
      contaNome: this.contaNome, contaNivel: this.contaNivel,
      personagemAtual: this.personagemAtual ? { ...this.personagemAtual } : null,
      pendente: !!this.pending,
      mapa: this.mapId, capsula: this.capsuleId, estoque: this.stock,
      inimigos: this.enemies.size, elegiveis: this.eligible().length,
      timeCaido: this.down, ultimoTickMs: Number.isFinite(this.lastTick) ? this.now() - this.lastTick : null,
      ...this.stats, motivo: this.reason, ...this.rendimento.status()
    };
  }
}
