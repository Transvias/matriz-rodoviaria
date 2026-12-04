// Lê as praças de pedágio do OpenStreetMap (nós barrier=toll_booth e highway=toll_gantry, exportados pelo
// osmium em GeoJSON sequencial) e grava out/pracas.json com a tarifa de carro e por eixo de caminhão.
//
//   osmium tags-filter brasil.osm.pbf n/barrier=toll_booth n/highway=toll_gantry -R -o pracas.osm.pbf
//   osmium export pracas.osm.pbf -f geojsonseq -u type_id -x print_record_separator=false -o pracas.geojsonseq
//   PRACAS=pracas.geojsonseq node scripts/pracas.mjs
//
// Tarifa: tag charge do OSM, por exemplo "8.20BRL/motorcar;0.00BRL/motorcycle;8.20BRL/hgv/axle".
// Dados © colaboradores do OpenStreetMap (ODbL).

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const arquivo = process.env.PRACAS || '/mnt/osm/pracas.geojsonseq';
const linhas = readFileSync(arquivo, 'utf8').split('\n').map((l) => l.replace(/^\x1e/, '').trim()).filter(Boolean);

const CARRO = ['motorcar', 'car', 'motor_vehicle', 'vehicle'];
const EIXO = ['hgv/axle', 'truck/axle', 'goods/axle', 'axle'];
const RUMOS = { N: 0, NNE: 22.5, NE: 45, ENE: 67.5, E: 90, ESE: 112.5, SE: 135, SSE: 157.5, S: 180, SSW: 202.5, SW: 225, WSW: 247.5, W: 270, WNW: 292.5, NW: 315, NNW: 337.5 };

// "8.20BRL/motorcar", "8,20 BRL/motorcar", "BRL 8.20/motorcar", "85.00BRL motorcar" -> { motorcar: 8.2 }.
// Tarifa por dia ("Mo-Fr 9.80BRL/motorcar;Sa-Su 14.70BRL/motorcar"): vale a de dia útil, e a praça fica
// marcada como tarifa variável.
function tarifas(tags) {
  const out = {}, fds = {}, ruins = [];
  const partes = String(tags.charge || '').split(';').map((s) => s.trim()).filter(Boolean);
  for (const p of partes) {
    const m = p.match(/^(?:((?:Mo|Tu|We|Th|Fr|Sa|Su|PH)[A-Za-z,\- ]*?)\s+)?(?:BRL|R\$)?\s*(\d+(?:[.,]\d+)?)\s*(?:BRL|R\$)?\s*(?:[\/\s]\s*(.+))?$/i);
    if (!m) { ruins.push(p); continue; }
    const valor = Number(m[2].replace(',', '.'));
    const quem = (m[3] || 'vehicle').trim().toLowerCase().replace(/\s+/g, '');
    const soFimDeSemana = m[1] && /^(Sa|Su|PH)/i.test(m[1]) && !/Mo|Tu|We|Th|Fr/i.test(m[1]);
    (soFimDeSemana ? fds : out)[quem] = valor;
  }
  // Só fim de semana no mapa: usa esse. Senão, dia útil (sem misturar carro de dia útil com eixo de sábado).
  const variavel = Object.keys(out).length > 0 && Object.keys(fds).length > 0;
  if (!Object.keys(out).length) Object.assign(out, fds);
  // Também aparece como charge:motorcar=8.20 BRL.
  for (const [k, v] of Object.entries(tags)) {
    const m = k.match(/^charge:(.+)$/);
    if (!m || m[1] === 'conditional') continue;
    const n = String(v).match(/(\d+(?:[.,]\d{1,2})?)/);
    if (n) out[m[1].toLowerCase()] = Number(n[1].replace(',', '.'));
  }
  const pega = (chaves) => { for (const c of chaves) if (out[c] != null) return out[c]; return null; };
  return { carro: pega(CARRO), eixo: pega(EIXO), variavel, ruins };
}

// direction pode ser graus ("135") ou rumo ("SE"). forward/backward dependem do sentido da via: ficam sem rumo.
function rumo(v) {
  if (v == null) return null;
  const s = String(v).trim().toUpperCase();
  if (/^\d+(\.\d+)?$/.test(s)) return Number(s) % 360;
  return RUMOS[s] ?? null;
}

const pracas = [], ruins = [];
let semTarifa = 0, semEixo = 0, rumoTexto = 0;
for (const l of linhas) {
  const f = JSON.parse(l);
  if (f.geometry?.type !== 'Point') continue;
  const t = f.properties || {};
  const id = Number(String(f.id).replace(/^n/, ''));
  const tar = tarifas(t);
  if (tar.ruins.length) ruins.push(`${id}: ${t.charge}`);
  if (tar.carro == null) semTarifa++;
  if (tar.eixo == null) semEixo++;
  if (t.direction != null && rumo(t.direction) == null) rumoTexto++;
  const [lon, lat] = f.geometry.coordinates;
  pracas.push({
    id, lat: +lat.toFixed(7), lon: +lon.toFixed(7),
    nome: t.name || t.note || t.description || '',
    operador: t.operator || '',
    tipo: t.highway === 'toll_gantry' ? 'portico' : 'praca',
    carro: tar.carro, eixo: tar.eixo, variavel: tar.variavel,
    direcao: rumo(t.direction),
    conferido: t.check_date || t['check_date:charge'] || t.survey_date || null,
  });
}

mkdirSync(new URL('../out/', import.meta.url), { recursive: true });
writeFileSync(new URL('../out/pracas.json', import.meta.url), JSON.stringify(pracas));

const texto = [
  `${pracas.length} praças/pórticos no OSM`,
  `${pracas.length - semTarifa} com tarifa de carro, ${pracas.length - semEixo} com tarifa por eixo`,
  `${pracas.filter((p) => p.direcao != null).length} com direção em graus/rumo, ${rumoTexto} com direção em texto (ignorada)`,
  ruins.length ? `charge que não entendi (${ruins.length}): ${ruins.slice(0, 15).join(' | ')}` : 'todas as tags charge foram entendidas',
].join('\n');
console.log(texto);
if (process.env.GITHUB_ACTIONS) console.log(`::notice title=Praças de pedágio::${texto.replace(/%/g, '%25').replace(/\n/g, '%0A')}`);
