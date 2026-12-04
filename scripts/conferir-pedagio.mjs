// Confere o pedágio calculado por tabela (scripts/pedagio.mjs) contra rotas de verdade do OSRM:
// para uma amostra de pares, pede a rota com annotations=nodes e soma as praças pelas quais ela passa
// (o nó da praça está na lista de nós da rota, no sentido certo). Precisa do OSRM no ar.

import { readFileSync, readdirSync, existsSync, writeFileSync } from 'node:fs';

const OSRM = process.env.OSRM_URL || 'http://127.0.0.1:5000';
const cidades = JSON.parse(readFileSync(new URL('../data/cidades.json', import.meta.url), 'utf8'));
const N = cidades.length;
const idx = Object.fromEntries(cidades.map((c, i) => [c.slug, i]));
const arqMeta = new URL('../out/pedagio.json', import.meta.url);
if (!existsSync(arqMeta)) { console.log('Sem out/pedagio.json, nada a conferir.'); process.exit(0); }
const meta = JSON.parse(readFileSync(arqMeta, 'utf8'));
const porId = new Map(meta.pracas.map((p) => [p.id, p]));
const dir = new URL('../out/pedagio/', import.meta.url);
const origens = readdirSync(dir).filter((f) => f.endsWith('.bin')).map((f) => f.slice(0, -4));

const avisar = (titulo, texto) => {
  console.log(`== ${titulo}\n${texto}`);
  if (process.env.GITHUB_ACTIONS) console.log(`::notice title=${titulo}::${texto.replace(/%/g, '%25').replace(/\n/g, '%0A')}`);
};
const metros = (a, b) => {
  const r = (x) => (x * Math.PI) / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lon - a.lon) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
};
const rumoDe = (a, b) => {
  const r = (x) => (x * Math.PI) / 180;
  const y = Math.sin(r(b[0] - a[0])) * Math.cos(r(b[1]));
  const x = Math.cos(r(a[1])) * Math.sin(r(b[1])) - Math.sin(r(a[1])) * Math.cos(r(b[1])) * Math.cos(r(b[0] - a[0]));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
};
const difAng = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };
const chave = (p) => p.nome.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function lerBin(slug, destino) {
  const b = readFileSync(new URL(`${slug}.bin`, dir)), j = idx[destino];
  const v = (x) => (x === 0xffff ? null : x / 100);
  // Praças da rota pela tabela (pedagio-pracas/<slug>.bin, na ordem dos destinos).
  let pracas = [];
  const arq = new URL(`../out/pedagio-pracas/${slug}.bin`, import.meta.url);
  if (existsSync(arq)) {
    const l = readFileSync(arq);
    let ini = 0;
    const qtd = (v) => (v === 255 ? 0 : v & 127);
    for (let d = 0; d < j; d++) ini += qtd(b[N * 4 + d]);
    const n = qtd(b[N * 4 + j]);
    for (let k = 0; k < n; k++) { const p = meta.pracas[l.readUInt16LE((ini + k) * 2)]; pracas.push(`${p.nome || p.id} ${p.carro ?? '?'}`); }
  }
  const c = b[N * 4 + j];
  return { carro: v(b.readUInt16LE(j * 2)), eixo: v(b.readUInt16LE(N * 2 + j * 2)), n: c === 255 ? 255 : c & 127, variavel: c !== 255 && c >= 128, pracas };
}

async function pelaRota(o, d) {
  const a = cidades[idx[o]], b = cidades[idx[d]];
  const r = await fetch(`${OSRM}/route/v1/driving/${a.lon.toFixed(5)},${a.lat.toFixed(5)};${b.lon.toFixed(5)},${b.lat.toFixed(5)}?overview=full&geometries=geojson&annotations=nodes`);
  const j = await r.json();
  if (j.code !== 'Ok') return null;
  const nos = j.routes[0].legs.flatMap((l) => l.annotation.nodes);
  const geo = j.routes[0].geometry.coordinates;
  // Mesmo critério de scripts/pedagio.mjs: praças no sentido certo, na ordem da rota; isentas e repetidas
  // (comparando com todas as achadas antes) ficam fora.
  const naRota = new Set(nos), achadas = [];
  for (const id of naRota) {
    const p = porId.get(id);
    if (!p) continue;
    if (p.rumo != null) {
      // Sentido da rota no ponto da praça.
      let k = -1, melhor = Infinity;
      geo.forEach((c, i) => { const m = metros({ lat: c[1], lon: c[0] }, p); if (m < melhor) { melhor = m; k = i; } });
      const ida = k < geo.length - 1 ? rumoDe(geo[k], geo[k + 1]) : rumoDe(geo[k - 1], geo[k]);
      if (difAng(ida, p.rumo) > 60) continue;
    }
    achadas.push(p);
  }
  const contadas = achadas.filter((p, i) => {
    if (p.isento_se && p.isento_se.some((x) => naRota.has(x))) return false;
    return !achadas.slice(0, i).some((q) => (p.grupo && q.grupo === p.grupo) || (chave(q) && chave(q) === chave(p) && metros(q, p) < 5000) || metros(q, p) < 500);
  });
  const soma = (k) => (contadas.some((p) => p[k] == null) ? null : Math.round(contadas.reduce((s, p) => s + p[k], 0) * 100) / 100);
  return { carro: soma('carro'), eixo: soma('eixo'), n: contadas.length, pracas: contadas.map((p) => `${p.nome || p.id} ${p.carro ?? '?'}`) };
}

// Amostra fixa (mesma a cada rodada): 15 destinos por origem, sorteio com semente.
let semente = 42;
const sorteio = () => ((semente = (semente * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const pares = [];
for (const o of origens.slice(0, 40)) for (let k = 0; k < 15; k++) {
  const d = cidades[Math.floor(sorteio() * N)].slug;
  if (d !== o) pares.push([o, d]);
}
const conhecidos = [
  ['sao-paulo-sp', 'rio-de-janeiro-rj'], ['rio-de-janeiro-rj', 'sao-paulo-sp'], ['sao-paulo-sp', 'brasilia-df'],
  ['sao-paulo-sp', 'curitiba-pr'], ['sao-paulo-sp', 'belo-horizonte-mg'], ['campinas-sp', 'sao-paulo-sp'],
  ['sao-paulo-sp', 'santos-sp'], ['curitiba-pr', 'florianopolis-sc'], ['belo-horizonte-mg', 'rio-de-janeiro-rj'],
].filter(([o]) => origens.includes(o));

let iguais = 0, perto = 0, total = 0;
const difs = [];
for (const [o, d] of [...conhecidos, ...pares]) {
  const t = lerBin(o, d);
  let r = null;
  try { r = await pelaRota(o, d); } catch (e) { console.log(`rota ${o} -> ${d} falhou: ${e.message}`); }
  if (!r) continue;
  total++;
  const ok = t.carro === r.carro && t.n === r.n;
  if (ok) iguais++;
  else if (t.carro != null && r.carro != null && Math.abs(t.carro - r.carro) <= 0.1 * Math.max(t.carro, r.carro)) perto++;
  if (!ok) {
    const so = (a, b) => a.filter((x) => !b.includes(x));
    difs.push(`${o} -> ${d}: tabela R$ ${t.carro} (${t.n}) x rota R$ ${r.carro} (${r.n}); só na tabela: [${so(t.pracas, r.pracas).join(', ')}]; só na rota: [${so(r.pracas, t.pracas).join(', ')}]`);
  }
}
avisar('Pedágio: pares conhecidos', conhecidos.map(([o, d]) => { const t = lerBin(o, d); return `${o} -> ${d}: carro R$ ${t.carro}, eixo R$ ${t.eixo}, ${t.n} praças [${t.pracas.join(', ')}]`; }).join('\n') || '(nenhuma origem conhecida nesta rodada)');
avisar('Pedágio: tabela x rota', `${iguais}/${total} iguais, ${perto} diferentes em até 10%.\n${difs.slice(0, 6).join('\n')}`);
// Relatório completo vai no pacote (as anotações do GitHub cortam textos longos).
writeFileSync(new URL('../out/pedagio-conferencia.txt', import.meta.url), `${iguais}/${total} iguais, ${perto} diferentes em até 10%.\n\n${difs.join('\n')}\n`);
