# Dragon Ball Idle — cliente

Cliente de terminal para Node.js 22 ou superior. Esta pasta é um projeto independente e contém seu próprio repositório Git.

## Instalação e uso

Execute dentro desta pasta:

```sh
pnpm install --frozen-lockfile
pnpm start --ajuda
pnpm start --mapas
pnpm start --importar-sessao --sessao sessao.local.json
pnpm start --sessao sessao.local.json
```

No Windows, também é possível usar `executar.cmd --ajuda` ou `executar.cmd --sessao CAMINHO`. Os caminhos relativos de sessão são resolvidos a partir da pasta em que o comando é executado. Sem `--sessao`, o cliente usa `sessao.local.json` nessa pasta. Os atalhos já existentes na pasta acima continuam funcionando.

As sessões contêm credenciais e ficam fora do Git. Consulte [os comandos e detalhes de uso](docs/LEIA-ME.txt).

## Estrutura

| Pasta | Conteúdo |
| --- | --- |
| `src/` | CLI, conexão e regras do cliente |
| `data/` | Catálogo de mapas e referência de Saga |
| `tests/` | Testes automatizados |
| `tests/fixtures/` | Casos de referência usados pelos testes |
| `scripts/` | Ferramentas para gerar catálogo e casos do radar |
| `benchmarks/` | Medição de desempenho; resultado local ignorado pelo Git |
| `docs/` | Documentação dos comandos |

`cli.mjs` é uma entrada de compatibilidade para os atalhos antigos. A entrada principal é `src/cli.mjs`.

## Desenvolvimento

```sh
pnpm test
pnpm benchmark
pnpm gerar:catalogo CAMINHO/shared-modos.js
pnpm gerar:radar CAMINHO/shared-modos.js
```

As ferramentas de geração recebem o arquivo público de origem como argumento. Sem argumento, procuram `tmp/analysis/shared-modos.js` dentro deste projeto. Esse arquivo é usado somente na geração; execução e testes usam os dados já incluídos no repositório.

Os scripts para colar no navegador continuam na pasta `../scripts`, fora deste repositório do cliente.
