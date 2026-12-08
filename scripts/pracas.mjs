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
// Partes com horário ("06:00-09:00") ou condição ("@ (...)") são tarifa de pico: não entram no valor,
// mas marcam a praça como variável.
const CONHECIDOS = new Set([...CARRO, ...EIXO, 'motorcycle', 'hgv', 'bus', 'goods', 'truck', 'moped', 'mofa', 'bicycle', 'motorcar/axle', 'trailer', 'caravan']);
function tarifas(tags) {
  const out = {}, fds = {}, ruins = [];
  let pico = false;
  const partes = String(tags.charge || '').split(';').map((s) => s.trim()).filter(Boolean);
  for (const p of partes) {
    if (/@|\d{1,2}:\d{2}/.test(p)) { pico = true; continue; }
    const m = p.match(/^(?:((?:Mo|Tu|We|Th|Fr|Sa|Su|PH)[A-Za-z,\- ]*?)\s+)?(?:BRL|R\$)?\s*(\d+(?:[.,]\d+)?)\s*(?:BRL|R\$)?\s*(?:[\/\s]\s*(.+))?$/i);
    if (!m) { ruins.push(p); continue; }
    const valor = Number(m[2].replace(',', '.'));
    const quem = (m[3] || 'vehicle').trim().toLowerCase().replace(/\s+/g, '');
    if (!CONHECIDOS.has(quem)) { ruins.push(p); continue; }
    const soFimDeSemana = m[1] && /^(Sa|Su|PH)/i.test(m[1]) && !/Mo|Tu|We|Th|Fr/i.test(m[1]);
    (soFimDeSemana ? fds : out)[quem] = valor;
  }
  // Só fim de semana no mapa: usa esse. Senão, dia útil (sem misturar carro de dia útil com eixo de sábado).
  // Só tarifa de fim de semana/feriado no mapa também é variável (vale num dia, não em outro).
  const variavel = pico || Object.keys(fds).length > 0 || Object.keys(tags).some((k) => /^charge.*conditional/.test(k));
  if (!Object.keys(out).length) Object.assign(out, fds);
  // Também aparece como charge:motorcar=8.20 BRL.
  for (const [k, v] of Object.entries(tags)) {
    const m = k.match(/^charge:(.+)$/);
    if (!m || /conditional/.test(m[1])) continue;
    const n = String(v).trim().match(/^(?:BRL|R\$)?\s*(\d+(?:[.,]\d+)?)\s*(?:BRL|R\$)?$/i);
    if (n) out[m[1].toLowerCase().replace(/:/g, '/')] = Number(n[1].replace(',', '.'));
    else ruins.push(`${k}=${v}`);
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

// Correções conferidas na fonte (site da concessionária, ARTESP, ANTT): data/pedagio-correcoes.csv.
// acao "tarifa" troca carro/eixo (vazio = mantém o do mapa) e, se preenchidos, nome e operador; "ignorar" tira a praça do cálculo
// (pórtico duplicado, praça desativada, cobrança que ainda não começou).
// variavel "sim" = tarifa muda com horário/dia (a página avisa); "sem_valor" = cobra sem tarifa oficial; grupo = pórticos que cobram uma vez só
// por viagem (ex.: free flow por trecho): na mesma rota, conta só o primeiro do grupo.
// isento_se = ids de praças separados por "|": se a rota passa por uma delas, este pórtico não cobra
// (ex.: quem paga Arujá não paga o free flow da Dutra na Grande SP). Sem vírgula dentro dos campos.
const correcoes = readFileSync(new URL('../data/pedagio-correcoes.csv', import.meta.url), 'utf8')
  .trim().split(/\r?\n/).slice(1).filter((l) => l.trim() && !l.startsWith('#'))
  .map((l) => {
    const campos = l.split(',');
    // 10 campos (até obs) ou 16 (com lat..direcao). Vírgula ou aspas dentro de um campo desalinham as colunas.
    if ((campos.length !== 10 && campos.length !== 16) || l.includes('"')) {
      console.log(`::warning::Correção ignorada (${campos.length} campos; use ";" em vez de vírgula e não use aspas): ${l.slice(0, 80)}`);
      return null;
    }
    const [id, acao, carro, eixo, variavel, grupo, isento, data, fonte, , lat, lon, nome, operador, tipo, direcao] = campos.map((v) => (v ?? '').trim());
    return { id: Number(id), acao, carro, eixo, variavel, grupo, isento, data, fonte, lat, lon, nome, operador, tipo, direcao };
  })
  .filter(Boolean);
const noMapa = pracas.length;
let corrigidas = 0, novas = 0;
// acao "nova": praça/pórtico que falta no mapa (id negativo, para não colidir com os do OSM), com lat, lon,
// nome, operador, tipo (praca|portico) e direcao (mesma convenção da tag direction do OSM; vazio = os dois sentidos).
const novasAceitas = new Set();
for (const c of correcoes.filter((x) => x.acao === 'nova')) {
  const lat = Number(c.lat), lon = Number(c.lon);
  // Brasil: lat -34..6, lon -74..-28 (pega lat/lon vazias, que viram 0, e lat/lon trocadas).
  if (!(c.id < 0) || c.lat === '' || c.lon === '' || !(lat > -34 && lat < 6 && lon > -74 && lon < -28) || pracas.some((p) => p.id === c.id)) {
    console.log(`::warning::Praça nova ${c.id} ignorada: precisa de id negativo único e lat/lon no Brasil.`);
    continue;
  }
  const direcao = c.direcao !== '' ? rumo(c.direcao) : null;
  if (c.direcao !== '' && direcao == null) console.log(`::warning::Praça nova ${c.id}: direção "${c.direcao}" não entendida, conta nos dois sentidos.`);
  pracas.push({
    id: c.id, lat, lon, nome: c.nome, operador: c.operador, tipo: c.tipo === 'portico' ? 'portico' : 'praca',
    carro: null, eixo: null, variavel: false, direcao, conferido: null,
  });
  novasAceitas.add(c);
  novas++;
}
for (const c of correcoes) {
  if (c.acao === 'nova' && !novasAceitas.has(c)) continue; // já avisada acima; não mexe em outra praça com o mesmo id
  const k = pracas.findIndex((p) => p.id === c.id);
  if (k < 0) { console.log(`::warning::Correção para a praça ${c.id}, que não está mais no mapa.`); continue; }
  if (!['ignorar', 'tarifa', 'nova'].includes(c.acao)) { console.log(`::warning::Correção da praça ${c.id} com ação desconhecida "${c.acao}" (use tarifa, ignorar ou nova).`); continue; }
  corrigidas++;
  if (c.acao === 'ignorar') { pracas.splice(k, 1); continue; }
  const num = (v) => (v != null && v.trim() !== '' ? Number(v.replace(',', '.')) : null);
  if (num(c.carro) != null) pracas[k].carro = num(c.carro);
  if (num(c.eixo) != null) pracas[k].eixo = num(c.eixo);
  if (c.variavel === 'sim') pracas[k].variavel = true;
  // sem_valor: cobra, mas sem tarifa oficial (ex.: cobrança indígena na MT-235). Entra na rota e na lista com
  // valor zero (não soma) e a página avisa que a rota inclui essa cobrança.
  if (c.variavel === 'sem_valor') { pracas[k].sem_valor = true; pracas[k].carro = 0; pracas[k].eixo = 0; pracas[k].variavel = false; }
  if (c.nome) pracas[k].nome = c.nome;
  if (c.operador) pracas[k].operador = c.operador;
  if (c.tipo === 'portico' || c.tipo === 'praca') pracas[k].tipo = c.tipo; // ex.: praça que virou pórtico de free flow
  if (c.grupo) pracas[k].grupo = c.grupo;
  if (c.isento) pracas[k].isento_se = c.isento.split('|').map(Number).filter(Boolean);
  pracas[k].conferido = c.data || pracas[k].conferido;
  pracas[k].fonte = c.fonte || null;
}

mkdirSync(new URL('../out/', import.meta.url), { recursive: true });
writeFileSync(new URL('../out/pracas.json', import.meta.url), JSON.stringify(pracas));

const texto = [
  `${noMapa} praças/pórticos no OSM (${noMapa - (pracas.length - novas)} ignoradas pelas correções)`,
  `${noMapa - semTarifa} com tarifa de carro, ${noMapa - semEixo} com tarifa por eixo (antes das correções)`,
  `${corrigidas} correções aplicadas de data/pedagio-correcoes.csv (${novas} praças novas, fora do mapa)`,
  `${pracas.filter((p) => p.direcao != null).length} com direção em graus/rumo, ${rumoTexto} com direção em texto (ignorada)`,
  ruins.length ? `charge que não entendi (${ruins.length}): ${ruins.slice(0, 15).join(' | ')}` : 'todas as tags charge foram entendidas',
].join('\n');
console.log(texto);
if (process.env.GITHUB_ACTIONS) console.log(`::notice title=Praças de pedágio::${texto.replace(/%/g, '%25').replace(/\n/g, '%0A')}`);
