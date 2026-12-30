#!/usr/bin/env bash
# Testa se este servidor alcança cada fonte do painel. Só lê dados; não grava nem publica nada.
# Uso: bash testar-fontes.sh   (sai com erro se alguma fonte falhar)
set -u
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
FALHAS=0
SAIDA=${GITHUB_STEP_SUMMARY:-/dev/null}
printf '| Fonte | Resultado | HTTP | Bytes | Segundos |\n|---|---|---|---|---|\n' >> "$SAIDA"

# testar NOME TEXTO_ESPERADO URL: aprovada só com HTTP 200 e o conteúdo esperado (página de bloqueio não conta).
testar() {
  local info http bytes seg r ua=(-A 'Mozilla/5.0')
  case "$3" in *stlouisfed.org*) ua=();; esac # o FRED pode não responder a quem se identifica só como Mozilla/5.0
  rm -f "$T/r"
  info=$(curl -sSL --retry 1 --connect-timeout 15 --max-time 120 "${ua[@]}" -o "$T/r" -w '%{http_code} %{size_download} %{time_total}' "$3" 2>"$T/e")
  read -r http bytes seg <<< "$info"
  if [ "$http" = 200 ] && LC_ALL=C grep -aqE "$2" "$T/r"; then r=OK
  else r=FALHOU; FALHAS=$((FALHAS + 1)); fi
  printf '%-7s %-28s HTTP %s, %s bytes, %s s %s\n' "$r" "$1" "$http" "$bytes" "$seg" "$(head -c 200 "$T/e" | tr '\n' ' ')"
  printf '| %s | %s | %s | %s | %s |\n' "$1" "$r" "$http" "$bytes" "$seg" >> "$SAIDA"
}

ANO=$(date +%Y); INI=$(date -d '30 days ago' +%F); BR=$(date -d '30 days ago' +%d/%m/%Y); HOJE=$(date +%d/%m/%Y)
P=$(printf '{"index":"IBOVESPA","language":"pt-br","year":"%s"}' "$ANO" | base64 | tr -d '\n')
testar 'B3: Ibovespa' 'rateValue1' "https://sistemaswebb3-listados.b3.com.br/indexStatisticsProxy/IndexCall/GetPortfolioDay/$P"

# A curva de juros sai em um arquivo por pregão: procura o mais recente dos últimos 10 dias.
ok=0
for i in 1 2 3 4 5 6 7 8 9 10; do
  D=$(date -d "$i days ago" +%y%m%d); rm -rf "$T/c"; mkdir "$T/c"
  http=$(curl -sSL --connect-timeout 15 --max-time 60 -A 'Mozilla/5.0' -o "$T/c/a.zip" -w '%{http_code}' "https://www.b3.com.br/pesquisapregao/download?filelist=TS$D.ex_" 2>"$T/e")
  [ -s "$T/c/a.zip" ] || continue
  (cd "$T/c" && unzip -qo a.zip </dev/null; for f in *.ex_ *.exe; do [ -f "$f" ] && unzip -qo "$f" </dev/null; done) >/dev/null 2>&1
  n=$(cat "$T"/c/*.txt 2>/dev/null | LC_ALL=C grep -acE '^.{21}PRE ')
  if [ "$n" -gt 0 ]; then ok=1; break; fi
done
if [ $ok = 1 ]; then r=OK; det="arquivo $D, $n linhas PRE"; else r=FALHOU; det="último HTTP $http"; FALHAS=$((FALHAS + 1)); fi
printf '%-7s %-28s %s\n' "$r" 'B3: curva de juros (DI)' "$det"
printf '| B3: curva de juros (DI) | %s | %s | %s | |\n' "$r" "$http" "$det" >> "$SAIDA"

testar 'Tesouro: NTN-B 2050' 'Tesouro IPCA\+ com Juros Semestrais;15/08/2050;' 'https://www.tesourotransparente.gov.br/ckan/dataset/df56aa42-484a-4a59-8184-7676580c81e3/resource/796d2059-14e9-44e3-80c9-2d9e30b405c1/download/precotaxatesourodireto.csv'
testar 'Banco Central: séries' '"valor"' "https://api.bcb.gov.br/dados/serie/bcdata.sgs.1/dados?formato=json&dataInicial=$BR&dataFinal=$HOJE"
testar 'Banco Central: Focus' 'Mediana' 'https://olinda.bcb.gov.br/olinda/servico/Expectativas/versao/v1/odata/ExpectativasMercadoAnuais?$top=1&$format=json'
testar 'Fed de St. Louis' 'DGS10' "https://fred.stlouisfed.org/graph/fredgraph.csv?id=DGS10&cosd=$INI"
testar 'BCE: curva de 10 anos' 'OBS_VALUE' "https://data-api.ecb.europa.eu/service/data/YC/B.U2.EUR.4F.G_N_A.SV_C_YM.SR_10Y?format=csvdata&detail=dataonly&startPeriod=$INI"
testar 'Fed de St. Louis: CPI' 'CPIAUCNS' "https://fred.stlouisfed.org/graph/fredgraph.csv?id=CPIAUCNS&cosd=$((ANO - 1))-01-01"
testar 'BCE: juros' 'OBS_VALUE' "https://data-api.ecb.europa.eu/service/data/FM/D.U2.EUR.4F.KR.DFR.LEV?format=csvdata&detail=dataonly&startPeriod=$INI"
testar 'BCE: câmbio' '^PK' 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist.zip'
testar 'Eurostat: inflação' '"value"' "https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/prc_hicp_minr?format=JSON&freq=M&unit=RCH_A&coicop18=TOTAL&geo=EA&sinceTimePeriod=$((ANO - 1))-01"

# Diagnóstico: quais formas de identificação o FRED aceita (as mesmas do robô). Não conta como falha.
for f in '' "-A|Mozilla/5.0 (compatible; painel-mercado/1.0)" '--http1.1' '-A|Mozilla/5.0'; do
  IFS='|' read -ra op <<< "$f"
  printf 'FRED com [%s]: %s\n' "$f" "$(curl -sSL --connect-timeout 8 --max-time 12 "${op[@]}" -o /dev/null -w 'HTTP %{http_code}, %{size_download} bytes' "https://fred.stlouisfed.org/graph/fredgraph.csv?id=PAYEMS&cosd=$((ANO - 1))-01-01" 2>&1 | tr '\n' ' ')"
done

echo "Falhas: $FALHAS"
[ "$FALHAS" = 0 ]
