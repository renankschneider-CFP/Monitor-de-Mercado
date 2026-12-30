# Monitor de Mercado

Painel de dados de mercado do Brasil, dos Estados Unidos e da Europa, atualizado automaticamente.

- `site/index.html`: a página.
- `site/robo.js`: busca os dados nas fontes oficiais e grava em `site/dados.json`.
- `site/dados.json`: criado e atualizado pelo robô. Não apague: ele guarda o histórico dos juros futuros.
- `site/precos-fed.txt`: preços da tabela do Fed, colados à mão.
- `.github/workflows/atualizar.yml`: roda o robô a cada 30 minutos em dias úteis e publica a página.
- `testar-fontes.sh`: confere se o servidor do GitHub alcança cada fonte.
