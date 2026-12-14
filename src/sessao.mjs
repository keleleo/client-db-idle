import { randomUUID } from 'node:crypto';
export const ORIGIN = 'https://dragonballidle.online';

export function normalizeSession(input) {
  if (!input || typeof input !== 'object') throw new Error('Arquivo de sessão inválido.');
  const cookie = String(input.cookie ?? '').replace(/^cookie:\s*/i, '').trim();
  const token = String(input.token ?? '').trim();
  if ((!cookie && !token) || /[\r\n]/.test(cookie) || /[\r\n]/.test(token)) throw new Error('Cookie/token ausente ou inválido.');
  if (input.tabId && (typeof input.tabId !== 'string' || /[\r\n]/.test(input.tabId))) throw new Error('ID de sessão inválido.');
  return { cookie, token, tabId: typeof input.tabId === 'string' && input.tabId ? input.tabId : randomUUID() };
}

export class Api {
  constructor(session, { fetcher = fetch } = {}) { this.session = normalizeSession(session); this.fetcher = fetcher; }
  async request(path, method = 'GET', data) {
    // Destino fixo: credenciais nunca são enviadas a host arbitrário.
    const endpoints = { '/auth/me': 'GET', '/player': 'GET', '/session/claim': 'POST', '/autohelper': 'PUT', '/health/live': 'GET', '/daily/claim': 'POST', '/saga': 'GET', '/saga/resgatar': 'POST', '/medic/heal': 'POST', '/shop/buy': 'POST' };
    const box = method === 'GET' && /^\/box\?(?:excludeTeam=true&excludeLocked=true&)?page=[1-9]\d*$/.test(path);
    const equipe = method === 'POST' && /^\/team\/(add|remove|active)$/.test(path);
    if (!box && !equipe && endpoints[path] !== method) throw new Error('Endpoint/método não permitido.');
    const { cookie, token, tabId } = this.session;
    const response = await this.fetcher(ORIGIN + path, {
      method, redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: {
        'Content-Type': 'application/json', 'X-DBIW-Tab': tabId, 'X-DBIW-Lang': 'pt-BR', Origin: ORIGIN,
        ...(cookie ? { Cookie: cookie } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      ...(data === undefined ? {} : { body: JSON.stringify(data) })
    });
    const body = response.status === 204 ? null : await response.json().catch(() => null);
    if (!response.ok) {
      if (response.status === 401) throw new Error('Sessão expirada. Entre no site oficial e importe o Cookie novamente.');
      if (response.status === 409) throw new Error('SESSION_BUSY: feche a outra aba ou use --assumir para transferir a sessão.');
      if (response.status === 403) throw new Error('Acesso recusado. Confira login/verificação no site oficial.');
      throw new Error(`Servidor retornou HTTP ${response.status}.`);
    }
    // Atualizações da sessão recebidas do mesmo host ficam apenas em memória.
    const cookies = response.headers.getSetCookie?.() ?? [];
    if (cookies.length) {
      const jar = new Map(cookie.split(';').filter(Boolean).map(c => { const i = c.indexOf('='); return [c.slice(0, i).trim(), c.slice(i + 1)]; }));
      for (const c of cookies) { const part = c.split(';')[0]; const i = part.indexOf('='); if (i > 0) jar.set(part.slice(0, i), part.slice(i + 1)); }
      this.session.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    }
    return body;
  }
}
