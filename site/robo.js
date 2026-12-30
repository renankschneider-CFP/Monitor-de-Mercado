// Robô do painel de mercado: gera dados.json (Ibovespa, DI de 5 anos e NTN-B Principal) e painel.html.
// Roda no Mac sem instalar nada (osascript -l JavaScript robo.js PASTA) ou em servidores com Node (node robo.js PASTA).
// Fontes oficiais: B3 (Ibovespa e DI) e Tesouro Nacional (NTN-B Principal), Fed de St. Louis (dados dos EUA) e Banco Central Europeu (câmbio e juros do euro). Nenhum valor é estimado ou inventado.
const ANOS = 20; // maior janela de histórico da página
const ANOS_DI = 9; // DI: um ponto por semana nos últimos 9 anos; antes disso, um por mês
const B3 = 'https://sistemaswebb3-listados.b3.com.br/indexStatisticsProxy/IndexCall/GetPortfolioDay/';
const TESOURO = 'https://www.tesourotransparente.gov.br/ckan/dataset/df56aa42-484a-4a59-8184-7676580c81e3/resource/796d2059-14e9-44e3-80c9-2d9e30b405c1/download/precotaxatesourodireto.csv';
const TITULO = 'Tesouro IPCA+;'; // NTN-B Principal. O ponto e vírgula deixa de fora o título com juros semestrais, o Renda+ e o Educa+

const SWAP = 'https://www.b3.com.br/pesquisapregao/download?filelist=TS'; // curva diária da B3; a curva PRE é a dos contratos de DI futuro
const PRAZO = 1260; // 5 anos em dias úteis (5 x 252)

const FRED = 'https://fred.stlouisfed.org/graph/fredgraph.csv?id='; // Fed de St. Louis
const BCE = 'https://data-api.ecb.europa.eu/service/data/';
const CAMBIO = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist.zip'; // cotações de referência do BCE, uma linha por dia

const numero = s => Number(String(s).replace(/\./g, '').replace(',', '.'));
const dois = n => String(n).padStart(2, '0');

// Preços dos futuros de Fed Funds copiados do CME FedWatch (arquivo precos-fed.txt). A primeira data dd/mm/aaaa do texto é o dia dos preços.
function lerPrecosFed(t, hoje) {
  const c = [...t.matchAll(/ZQ([FGHJKMNQUVXZ])\d?(\d)\b/g)].map(x => 'ZQ' + x[1] + x[2]), v = [...t.matchAll(/\b9\d[.,]\d{2,4}\b/g)].map(x => Number(x[0].replace(',', '.')));
  if (c.length < 3) throw Error('não achei os códigos ZQ');
  if (c.length !== v.length || new Set(c).size !== c.length) throw Error(`achei ${c.length} códigos e ${v.length} preços`);
  const m = t.match(/\b(\d\d)\/(\d\d)\/(20\d\d)\b/), dia = m && `${m[3]}-${m[2]}-${m[1]}`;
  if (!dia || Number.isNaN(Date.parse(dia))) throw Error('falta a data dos preços na primeira linha, como 30/12/2026');
  if (dia > hoje) throw Error('a data dos preços está no futuro');
  const p = {}; c.forEach((k, i) => { p[k] = v[i]; });
  return { dia, p };
}

// Inflação em 12 meses a partir do índice mensal.
function em12Meses(s) {
  const m = new Map(s);
  return s.map(([d, v]) => [d, m.get((Number(d.slice(0, 4)) - 1) + d.slice(4)), v]).filter(x => x[1]).map(([d, a, v]) => [d, Math.round((v / a - 1) * 1e4) / 100]);
}

// Payroll: vagas criadas no mês, em milhares, pela diferença entre dois meses seguidos.
function vagasNoMes(s) {
  const m = new Map(s), antes = d => { const [a, b] = d.split('-').map(Number); return b > 1 ? `${a}-${dois(b - 1)}-01` : `${a - 1}-12-01`; };
  return s.filter(([d]) => m.has(antes(d))).map(([d, v]) => [d, Math.round(v - m.get(antes(d)))]);
}

// Resposta da B3 para um ano: uma linha por dia, uma coluna por mês (rateValue1 a rateValue12).
function lerIbov(texto, ano) {
  let j = JSON.parse(texto); if (typeof j === 'string') j = JSON.parse(j);
  const out = [];
  for (const l of j.results) for (let m = 1; m <= 12; m++) {
    const bruto = l['rateValue' + m]; if (bruto == null || bruto === '') continue;
    const v = numero(bruto);
    if (!(v > 1000)) throw Error(`valor estranho do Ibovespa em ${l.day}/${m}/${ano}: ${bruto}`);
    out.push([`${ano}-${dois(m)}-${dois(l.day)}`, v]);
  }
  return out;
}

// Linhas do Tesouro: título;vencimento;data;taxa de compra;taxa de venda;preço de compra;...
// Em cada data fica o vencimento mais longo disponível para compra. Devolve [data, taxa, ano do vencimento].
function lerNtnb(texto) {
  const dias = {};
  for (const l of texto.split(/\r?\n/)) {
    if (!l.startsWith(TITULO)) continue;
    const c = l.split(';'), iso = x => x.split('/').reverse().join('-'), v = numero(c[3]);
    if (!(v > 0) || !(numero(c[5]) > 0)) continue; // sem taxa ou preço de compra: não estava à venda
    if (v > 30) throw Error(`taxa estranha da NTN-B Principal em ${c[2]}: ${c[3]}`);
    const d = iso(c[2]), venc = iso(c[1]);
    if (!dias[d] || venc > dias[d][1]) dias[d] = [v, venc];
  }
  const s = Object.keys(dias).sort().map(d => [d, dias[d][0], dias[d][1].slice(0, 4)]);
  // Se o mais longo falta por até 5 pregões e volta, esses dias saem, para o gráfico não saltar à toa.
  return s.filter((x, k) => {
    const antes = s.slice(Math.max(0, k - 5), k).some(y => y[2] > x[2]), depois = s.slice(k + 1, k + 6).some(y => y[2] > x[2]);
    return !(antes && depois);
  });
}

// Linhas PRE da B3, em colunas fixas: data (12 a 19), dias úteis (47 a 51), sinal (52), taxa com 7 casas (53 a 66).
// Para cada dia, calcula a taxa no prazo exato de 5 anos entre os dois vencimentos vizinhos (capitalização por dia útil).
function lerDi(texto) {
  const dias = {}, ruins = new Set();
  for (const l of texto.split(/\r?\n/)) {
    if (l.slice(21, 26).trim() !== 'PRE') continue;
    const d = l.slice(11, 19), du = Number(l.slice(46, 51)), taxa = Number(l.slice(51, 52) + l.slice(52, 66)) / 1e7;
    if (!/^20\d{6}$/.test(d) || !(du > 0) || !Number.isFinite(taxa)) { ruins.add(d); continue; }
    (dias[d] = dias[d] || []).push([du, du / 252 * Math.log(1 + taxa / 100)]);
  }
  const out = [];
  for (const d in dias) {
    if (ruins.has(d)) continue; // dia com linha fora do formato: melhor sem valor do que com valor errado
    const c = dias[d].sort((a, b) => a[0] - b[0]), j = c.findIndex(p => p[0] >= PRAZO);
    if (j < 0) continue; // curva mais curta que 5 anos: sem valor nesse dia
    let f = c[j][1];
    if (c[j][0] > PRAZO) { if (!j) continue; const [a, b] = [c[j - 1], c[j]]; f = a[1] + (b[1] - a[1]) * (PRAZO - a[0]) / (b[0] - a[0]); }
    const v = Math.round((Math.exp(f * 252 / PRAZO) - 1) * 1e4) / 100;
    if (!(v > 1 && v < 40)) continue;
    out.push([`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`, v]);
  }
  if (!out.length && ruins.size) throw Error('formato inesperado no arquivo da B3');
  return out;
}

// CSV com cabeçalho. Colunas pela posição (número) ou pelo nome; ignora linhas sem valor.
function lerCsv(texto, colData, colValor) {
  const [cab, ...linhas] = texto.trim().split(/\r?\n/).map(l => l.split(',').map(c => c.trim().replace(/^"|"$/g, '')));
  const pos = c => typeof c === 'number' ? c : cab.indexOf(c), a = pos(colData), b = pos(colValor);
  if (a < 0 || b < 0 || b >= cab.length) throw Error('formato inesperado: ' + cab.join(',').slice(0, 80));
  return linhas.filter(l => /^\d{4}-\d\d-\d\d$/.test(l[a]) && l[b] !== '' && Number.isFinite(Number(l[b]))).map(l => [l[a], Number(l[b])]);
}

// DXY pela fórmula oficial da ICE, com as cotações do BCE (todas por 1 euro).
function calcularDxy(x) {
  return Math.round(50.14348112 * x.USD ** -0.576 * (x.JPY / x.USD) ** 0.136 * (x.USD / x.GBP) ** -0.119
    * (x.CAD / x.USD) ** 0.091 * (x.SEK / x.USD) ** 0.042 * (x.CHF / x.USD) ** 0.036 * 100) / 100;
}

// Dias a pedir, do mais útil ao menos útil: últimas duas semanas, uma quarta-feira por semana em 9 anos, o resto do último ano, uma quarta-feira por mês antes disso.
function diasDi(inicio, hoje, prontos) {
  const recentes = [], semanais = [], diarios = [], mensais = [], fim = Date.parse(hoje);
  for (let t = fim; t >= Date.parse(inicio); t -= 864e5) {
    const d = new Date(t).toISOString().slice(0, 10), s = new Date(t).getUTCDay();
    if (s === 0 || s === 6 || prontos.has(d)) continue;
    if (t > fim - 15 * 864e5) recentes.push(d); else if (t < fim - ANOS_DI * 365.25 * 864e5) { if (s === 3 && Number(d.slice(8)) <= 7) mensais.push(d); }
    else if (s === 3) semanais.push(d); else if (t > fim - 366 * 864e5) diarios.push(d);
  }
  return recentes.concat(semanais, diarios, mensais);
}

// Ordena por data, tira repetidos e corta o que passa da janela.
function arrumar(serie, inicio, hoje, minimo) {
  const s = [...new Map(serie)].filter(([d]) => d >= inicio && d <= hoje).sort((a, b) => a[0] < b[0] ? -1 : 1);
  if (s.length < minimo) throw Error(`histórico incompleto (${s.length} dias)`);
  return s;
}

// segundos: tempo máximo para baixar o histórico do DI nesta rodada. soDi: não busca Ibovespa e NTN-B de novo.
function rodar(pasta, sh, ler, gravar, segundos, soDi) {
  const agora = new Date(), ano = agora.getFullYear();
  const mmdd = `-${dois(agora.getMonth() + 1)}-${dois(agora.getDate())}`, hoje = ano + mmdd, inicio = (ano - ANOS) + mmdd;
  const rapido = u => `curl -fsSL --connect-timeout 8 --max-time 20 -A 'Mozilla/5.0' '${u}'`; // fontes pequenas: não seguram a abertura do painel
  // O Fed de St. Louis deixa sem resposta quem se apresenta só como "Mozilla/5.0". Tenta outras formas e guarda a que funcionou.
  const FORMAS = ['', "-A 'Mozilla/5.0 (compatible; painel-mercado/1.0)'", '--http1.1'];
  let formas = FORMAS;
  const baixarFred = u => {
    let erro = Error('o site não respondeu');
    for (const f of formas) try {
      const t = sh(`curl -fsSL --connect-timeout 8 --max-time 12 ${f} '${u}'`);
      if (!/^"?(observation_date|DATE)/i.test(t)) throw Error('resposta sem os dados');
      formas = [f, ...FORMAS.filter(x => x !== f)]; return t;
    } catch (e) { erro = e; }
    formas = formas.length > 1 ? formas.slice(0, 1) : []; // nenhuma serviu: tenta mais uma vez e depois desiste nesta rodada, para não segurar o painel
    throw erro;
  };
  const curl = u => `curl -fsSL --retry 1 --connect-timeout 10 --max-time 120 -A 'Mozilla/5.0' '${u}'`;
  let antigo = {}; try { antigo = JSON.parse(ler(pasta + '/dados.json')); } catch (e) {}
  const novo = Object.assign({}, antigo), linhas = [];
  for (const k of ['sofr', 'estr', 'fedprox']) delete novo[k]; // saíram do painel
  let falhas = 0;
  const fonte = (chave, nome, onde, fn, minimo = 100) => {
    const t0 = Date.now();
    try {
      novo[chave] = arrumar(fn(), inicio, hoje, minimo);
      const [d, v] = novo[chave][novo[chave].length - 1];
      linhas.push(`OK     ${nome}: ${novo[chave].length} dias, último ${d.split('-').reverse().join('/')} = ${v} (${Math.round((Date.now() - t0) / 1000)} s)`);
    } catch (e) {
      falhas++;
      linhas.push(`FALHOU ${nome} (${onde}): ${e.message}. ` + (antigo[chave] ? 'Mantive os dados da última vez.' : 'Este indicador ficará sem dados.'));
    }
  };
  if (!soDi) fonte('ibov', 'Ibovespa', 'site da B3', () => {
    // anos já guardados não são pedidos de novo, só o atual e o anterior
    const tem = (antigo.ibov || []).filter(x => x[0] < (ano - 1) + '-01-01'), prontos = new Set(tem.map(x => x[0].slice(0, 4)));
    // o primeiro ano guardado pode estar pela metade: pede de novo, a menos que já seja o começo da janela
    if (tem.length && tem[0][0].slice(0, 4) > String(ano - ANOS)) prontos.delete(tem[0][0].slice(0, 4));
    let tudo = tem;
    for (let a = ano - ANOS; a <= ano; a++) {
      if (prontos.has(String(a))) continue;
      const chave = sh(`printf %s '${JSON.stringify({ index: 'IBOVESPA', language: 'pt-br', year: String(a) })}' | base64 | tr -d '\\n'`);
      const s = lerIbov(sh(curl(B3 + chave.trim())), a);
      if (!s.length && a < ano && a > ano - 10) throw Error('a B3 não devolveu o ano ' + a);
      tudo = tudo.concat(s);
    }
    return tudo;
  });
  if (!soDi) fonte('ntnbp', 'NTN-B Principal mais longa', 'site do Tesouro Transparente', () => {
    const tmp = sh('mktemp').trim();
    try {
      const s = lerNtnb(sh(`${curl(TESOURO)} -o '${tmp}' && LC_ALL=C grep -F '${TITULO}' '${tmp}'`)).filter(x => x[0] >= inicio && x[0] <= hoje);
      novo.ntnbpv = s.filter((x, k) => !k || x[2] !== s[k - 1][2]).map(x => [x[0], x[2]]); // desde quando vale cada vencimento
      delete novo.ntnb; // versão antiga, com juros semestrais
      return s.map(x => [x[0], x[1]]);
    }
    finally { sh(`rm -f '${tmp}'`); }
  });
  if (!soDi) {
    const fred = (chave, nome, id) => fonte(chave, nome, 'site do Fed de St. Louis', () => lerCsv(baixarFred(`${FRED}${id}&cosd=${inicio}`), 0, 1));
    fred('fedt', 'Fed Funds, topo da faixa', 'DFEDTARU');
    fred('fedb', 'Fed Funds, base da faixa', 'DFEDTARL');
    fred('t10', 'Juros de 10 anos dos EUA', 'DGS10');
    fred('sp500', 'S&P 500', 'SP500');
    fred('nasdaq', 'Nasdaq', 'NASDAQCOM');
    const mensal = (chave, nome, id, conta) => fonte(chave, nome, 'site do Fed de St. Louis', () => conta(lerCsv(baixarFred(`${FRED}${id}&cosd=${ano - ANOS - 1}-01-01`), 0, 1)), 90);
    mensal('cpi', 'Inflação dos EUA em 12 meses (CPI)', 'CPIAUCNS', em12Meses);
    mensal('pce', 'Inflação dos EUA em 12 meses (PCE)', 'PCEPI', em12Meses);
    mensal('payroll', 'Payroll, vagas criadas no mês (mil)', 'PAYEMS', vagasNoMes);
    const bce = (chave, nome, serie) => fonte(chave, nome, 'site do Banco Central Europeu', () => lerCsv(sh(rapido(`${BCE}${serie}?format=csvdata&detail=dataonly&startPeriod=${inicio}`)), 'TIME_PERIOD', 'OBS_VALUE'));
    bce('dfr', 'Juros do BCE (depósito)', 'FM/D.U2.EUR.4F.KR.DFR.LEV');
    bce('eu10', 'Juros de 10 anos da zona do euro', 'YC/B.U2.EUR.4F.G_N_A.SV_C_YM.SR_10Y');
    let cambio;
    const moedas = () => {
      if (cambio) return cambio;
      const tmp = sh('mktemp -d').trim();
      try { cambio = sh(`cd '${tmp}' && ${rapido(CAMBIO)} -o a.zip && unzip -p a.zip`); } finally { sh(`rm -rf '${tmp}'`); }
      return cambio;
    };
    fonte('eurbrl', 'EUR/BRL', 'site do Banco Central Europeu', () => lerCsv(moedas(), 'Date', 'BRL'));
    fonte('eurusd', 'EUR/USD', 'site do Banco Central Europeu', () => lerCsv(moedas(), 'Date', 'USD'));
    fonte('dxy', 'DXY calculado', 'site do Banco Central Europeu', () => {
      const dias = {}, nomes = ['USD', 'JPY', 'GBP', 'CAD', 'SEK', 'CHF'];
      for (const m of nomes) for (const [d, v] of lerCsv(moedas(), 'Date', m)) (dias[d] = dias[d] || {})[m] = v;
      return Object.keys(dias).filter(d => nomes.every(m => dias[d][m] > 0)).map(d => [d, calcularDxy(dias[d])]);
    });
  }
  // Tabela do Fed: preços do arquivo precos-fed.txt, se ele existir.
  let precos = null; try { precos = ler(pasta + '/precos-fed.txt'); } catch (e) {}
  if (precos && !soDi) try {
    novo.fedprecos = lerPrecosFed(precos, hoje);
    linhas.push(`OK     Preços da tabela do Fed: ${novo.fedprecos.dia.split('-').reverse().join('/')}`);
  } catch (e) { falhas++; linhas.push(`FALHOU Preços da tabela do Fed (precos-fed.txt): ${e.message}.`); }
  // O histórico do DI vem em um arquivo por dia. Cada rodada baixa o que couber no tempo e guarda; a próxima continua dali.
  fonte('di5', 'DI de 5 anos', 'site da B3', () => {
    const tem = antigo.di5 || [], vazios = antigo.di5vazios || [];
    const falhas = Object.assign({}, antigo.di5falhas), desisti = () => Object.keys(falhas).filter(d => falhas[d] >= 3);
    const pedir = diasDi(inicio, hoje, new Set(vazios.concat(tem.map(x => x[0]), desisti())));
    if (!pedir.length) return tem;
    const curto = d => d.slice(2).replace(/-/g, ''), tmp = sh('mktemp -d').trim();
    try {
      sh(`cd '${tmp}' && export FIM=$(($(date +%s) + ${segundos})) && printf '%s\\n' ${pedir.map(curto).join(' ')} | xargs -P 6 -n 1 sh -c '[ $(date +%s) -lt $FIM ] || exit 0
mkdir "$1" && cd "$1" || exit 0
if curl -fsSL --connect-timeout 8 --max-time 15 -A "Mozilla/5.0" -o a.zip "${SWAP}$1.ex_"; then
  if [ ! -f a.zip ] || [ $(wc -c < a.zip) -lt 100 ]; then : > ../"$1".vazio
  else
    unzip -qo a.zip </dev/null; for f in *.ex_ *.exe; do [ -f "$f" ] && unzip -qo "$f" </dev/null; done
    if cat *.txt | LC_ALL=C grep -aE "^.{21}PRE " > p; then mv p ../"$1".pre; else : > ../"$1".erro; fi
  fi
else : > ../"$1".erro; fi
cd .. && rm -rf "$1"; exit 0' _ >/dev/null 2>&1; : > fim.pre`);
      const novos = lerDi(sh(`cd '${tmp}' && LC_ALL=C cat *.pre`));
      const arq = sh(`ls '${tmp}'`).split('\n'), erros = arq.filter(f => f.endsWith('.erro')).length;
      if (!novos.length && !tem.length) throw Error(erros ? 'a B3 não respondeu direito' : 'a B3 respondeu, mas sem a curva de juros');
      const s = tem.concat(novos), ultimo = s.map(x => x[0]).sort().pop();
      if (Date.parse(hoje) - Date.parse(ultimo) > 10 * 864e5) throw Error('sem dados novos desde ' + ultimo);
      // Dia antigo respondido sem taxa própria é feriado: não pedir de novo. Só vale se a B3 mandou dados nesta rodada.
      const feitos = new Set(arq.filter(f => /\.(pre|vazio)$/.test(f)).map(f => f.split('.')[0])), com = new Set(novos.map(x => x[0]));
      const resolvidos = novos.length ? pedir.filter(d => feitos.has(curto(d)) && !com.has(d) && Date.parse(hoje) - Date.parse(d) > 5 * 864e5) : [];
      // dia antigo (fora dos 9 anos) que falha 3 vezes enquanto outros chegam: a B3 não tem o arquivo
      const comErro = new Set(arq.filter(f => f.endsWith('.erro')).map(f => f.split('.')[0]));
      const antigoDi = d => Date.parse(d) < Date.parse(hoje) - ANOS_DI * 365.25 * 864e5;
      // Se dias mais novos, que existem, também falharam, a B3 só limitou os pedidos (cerca de 100 por rodada): não conta contra ninguém.
      if (pedir.some(d => comErro.has(curto(d)) && !antigoDi(d))) for (const d in falhas) delete falhas[d];
      else if (novos.length || arq.some(f => f.endsWith('.vazio')) || linhas.some(l => l.startsWith('OK'))) // a rede está funcionando
        for (const d of pedir) if (comErro.has(curto(d)) && antigoDi(d)) falhas[d] = (falhas[d] || 0) + 1;
      novo.di5falhas = falhas;
      novo.di5vazios = vazios.concat(resolvidos).filter(d => d >= inicio);
      const falta = diasDi(inicio, hoje, new Set(novo.di5vazios.concat(s.map(x => x[0]), desisti()))).filter(d => Date.parse(hoje) - Date.parse(d) > 5 * 864e5).length;
      if (falta && novos.length) linhas.push(`       Histórico do DI: ${s.length} dias prontos, faltam ${falta}.`);
      else if (falta) linhas.push('AVISO  A B3 não está mandando o resto do histórico do DI agora. O robô continua na próxima vez.');
      return s;
    } finally { sh(`rm -rf '${tmp}'`); }
  }, 1);
  if (Object.keys(novo).length) {
    const json = JSON.stringify(novo);
    gravar(pasta + '/dados.json', json);
    let pagina = null; try { pagina = ler(pasta + '/index.html'); } catch (e) {}
    if (pagina) {
      // Navegadores não deixam uma página aberta por duplo clique ler outro arquivo, então painel.html leva os dados dentro.
      const embutido = `<script>(()=>{const D=${JSON.stringify(json).replace(/</g, '\\u003c')},f=window.fetch.bind(window);window.fetch=(u,o)=>u==='dados.json'?Promise.resolve(new Response(D)):f(u,o)})()</script>`;
      gravar(pasta + '/painel.html', pagina.replace('<body>', () => '<body>' + embutido));
    }
  }
  return { texto: linhas.join('\n'), falhas };
}

// Entrada no Mac (osascript chama run) e no Node.
function run(argv) {
  ObjC.import('Foundation');
  const app = Application.currentApplication(); app.includeStandardAdditions = true;
  const sh = c => app.doShellScript(c, { alteringLineEndings: false });
  const ler = p => { const s = $.NSString.stringWithContentsOfFileEncodingError($(p), $.NSUTF8StringEncoding, null).js; if (typeof s !== 'string') throw Error('não li ' + p); return s; };
  const gravar = (p, t) => { if (!$(t).writeToFileAtomicallyEncodingError($(p), true, $.NSUTF8StringEncoding, null)) throw Error('não gravei ' + p); };
  const r = rodar(argv[0], sh, ler, gravar, Number(argv[1]) || 600, argv[2] === 'di');
  if (r.falhas) throw Error('\n' + r.texto);
  return r.texto;
}
if (typeof process !== 'undefined' && typeof require === 'function') {
  const fs = require('fs'), cp = require('child_process');
  const r = rodar(process.argv[2] || '.', c => cp.execSync(c, { encoding: 'utf8', maxBuffer: 1e8, stdio: ['ignore', 'pipe', 'pipe'] }),
    p => fs.readFileSync(p, 'utf8'), (p, t) => { fs.writeFileSync(p + '.tmp', t); fs.renameSync(p + '.tmp', p); }, Number(process.argv[3]) || 600, process.argv[4] === 'di');
  console.log(r.texto); process.exitCode = r.falhas ? 1 : 0;
}
