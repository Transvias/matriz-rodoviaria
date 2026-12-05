// Confere as tarifas de carro de out/pracas.json (mapa + correções) com a lista de fontes oficiais em
// data/pedagio-fontes.csv e diz o que precisa de atenção na atualização mensal:
// - praça cuja tarifa não está na tabela oficial da concessionária;
// - concessionária cujo mês de reajuste já passou desde a última conferência;
// - concessionária sem fonte cadastrada (as com mais praças primeiro).
// Não falha: só imprime (e manda ::warning:: no GitHub Actions).
//
//   node scripts/pracas.mjs && node scripts/conferir-tarifas.mjs

import { readFileSync } from 'node:fs';

const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const hoje = process.env.HOJE ? new Date(process.env.HOJE) : new Date();

const pracas = JSON.parse(readFileSync(new URL('../out/pracas.json', import.meta.url), 'utf8'));
const fontes = readFileSync(new URL('../data/pedagio-fontes.csv', import.meta.url), 'utf8')
  .trim().split(/\r?\n/).slice(1).filter((l) => l.trim() && !l.startsWith('#'))
  .map((l) => {
    const [operador, esfera, fonte, reajuste, conferido, tarifas, obs] = l.split(',').map((v) => (v ?? '').trim());
    return { operador, esfera, fonte, reajuste, conferido, tarifas: tarifas ? tarifas.split('|').map(Number) : [], obs };
  });

const avisos = [];
const porOperador = new Map();
for (const p of pracas) {
  const k = p.operador || '(sem operador)';
  if (!porOperador.has(k)) porOperador.set(k, []);
  porOperador.get(k).push(p);
}

// Última vez (até hoje) em que o mês de reajuste começou.
function ultimoReajuste(mes) {
  const m = MESES.indexOf(mes.toLowerCase());
  if (m < 0) return null;
  const ano = hoje.getUTCMonth() >= m ? hoje.getUTCFullYear() : hoje.getUTCFullYear() - 1;
  return new Date(Date.UTC(ano, m, 1));
}

for (const f of fontes) {
  const ps = porOperador.get(f.operador) || [];
  if (!ps.length) avisos.push(`${f.operador}: nenhuma praça com esse operador no mapa (nome mudou?)`);
  if (f.tarifas.length) {
    const fora = ps.filter((p) => p.carro != null && !f.tarifas.some((t) => Math.abs(t - p.carro) < 0.005));
    if (fora.length) avisos.push(`${f.operador}: ${fora.length} praça(s) com tarifa fora da tabela oficial (${f.tarifas.join(' ')}): `
      + fora.slice(0, 6).map((p) => `${p.id} ${p.nome || ''} ${p.carro}`).join('; '));
  }
  if (!f.conferido) avisos.push(`${f.operador}: sem conferência registrada (${f.obs || f.fonte})`);
  else if (f.reajuste) {
    const r = ultimoReajuste(f.reajuste);
    if (r && new Date(f.conferido) < r) avisos.push(`${f.operador}: reajuste de ${f.reajuste} depois da última conferência (${f.conferido}) — ${f.fonte}`);
  }
}

const conhecidos = new Set(fontes.map((f) => f.operador));
const semFonte = [...porOperador].filter(([k]) => !conhecidos.has(k)).sort((a, b) => b[1].length - a[1].length);

console.log(`${fontes.length} concessionárias com fonte; ${semFonte.length} operadores do mapa sem fonte cadastrada`);
for (const a of avisos) console.log(`- ${a}`);
console.log(`Sem fonte (mais praças primeiro): ${semFonte.slice(0, 25).map(([k, v]) => `${k} (${v.length})`).join(', ')}`);
if (process.env.GITHUB_ACTIONS) for (const a of avisos) console.log(`::warning title=Tarifa a conferir::${a.replace(/%/g, '%25')}`);
