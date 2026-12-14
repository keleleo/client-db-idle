export function lerOpcoes(args) {
  const opts = {};
  const valores = new Set(['mapa', 'sessao']);
  const flags = new Set(['ajuda', 'mapas', 'diagnostico', 'importar-sessao', 'observar', 'assumir']);
  for (let i = 0; i < args.length; i++) {
    const key = args[i].replace(/^--/, '');
    if (!args[i].startsWith('--') || (!valores.has(key) && !flags.has(key))) throw new Error('Opção inválida. Use --ajuda.');
    if (valores.has(key)) {
      if (!args[i + 1] || args[i + 1].startsWith('--')) throw new Error(`Falta valor de --${key}.`);
      opts[key] = args[++i];
    } else opts[key] = true;
  }
  return opts;
}
