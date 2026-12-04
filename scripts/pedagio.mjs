// Pedágio por par de cidades, calculado junto com a matriz (usado por scripts/matriz.mjs).
//
// Ideia: uma praça P está na rota de A até B quando ir de A até P e de P até B leva o mesmo tempo
// (e a mesma distância) que ir direto de A até B. O OSRM já devolve o tempo exato A->B na matriz;
// basta mais uma tabela praças->cidades (uma vez) e uma tabela origens->praças (por lote de origens).
// Assim dá para fazer todos os pares, sem rodar uma rota por par.
//
// Praças com sentido (tag direction do OSM) entram com "bearings" no OSRM: só contam quando a rota
// passa por elas naquele sentido. Praças de mesmo nome a menos de 5 km uma da outra na mesma rota
// (pórticos de free flow duplicados no mapa), ou quaisquer duas a menos de 500 m (cabines de faixas
// paralelas da mesma praça), contam uma vez só.
//
// Saída por cidade de origem: out/pedagio/<slug>.bin, com N = número de cidades, little-endian:
//   N x Uint16 = pedágio de carro na rota, em centavos               \  0xFFFF = sem rota, alguma praça da
//   N x Uint16 = pedágio por eixo de caminhão na rota, em centavos    /  rota sem essa tarifa, ou acima de R$ 655
//   N x Uint8  = número de praças na rota (até 126), + 128 se alguma tem tarifa variável (horário/dia);
//                255 = sem rota
// out/pedagio-pracas/<slug>.bin: as praças de cada rota, em ordem de destino, como Uint16 = posição da praça
// em pedagio.json (a quantidade por destino é o Uint8 do arquivo acima). Serve para conferir as praças que
// mais pesam e, no futuro, para listar as praças na página.
// E out/pedagio.json com as praças usadas e um resumo.

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';

const SEM = 0xffff;
const TOL_S = Number(process.env.PEDAGIO_TOL_S) || 1.5; // segundos
const TOL_M = Number(process.env.PEDAGIO_TOL_M) || 50;  // metros
const ENCAIXE_M = 5;          // a praça precisa estar a até 5 m de uma via roteável
const ABERTURA = 45;          // graus de tolerância no sentido da praça
const BLOCO_P = 250, BLOCO_C = 400;

const metros = (a, b) => {
  const r = (x) => (x * Math.PI) / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lon - a.lon) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
};
// Cidades com 5 casas, igual a scripts/matriz.mjs (o encaixe na malha precisa ser o mesmo da matriz).
const ponto = (c) => (c.slug ? `${c.lon.toFixed(5)},${c.lat.toFixed(5)}` : `${c.lon.toFixed(7)},${c.lat.toFixed(7)}`);
const seq = (de, n) => Array.from({ length: n }, (_, k) => de + k).join(';');
const chaveNome = (p) => p.nome.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export async function prepararPedagio({ OSRM, cidades, saida }) {
  const arqPracas = new URL('../out/pracas.json', import.meta.url);
  if (process.env.PEDAGIO === 'nao' || !existsSync(arqPracas)) return null;
  const todas = JSON.parse(readFileSync(arqPracas, 'utf8'));
  const N = cidades.length;

  async function get(caminho) {
    for (let tentativa = 1; ; tentativa++) {
      try {
        const r = await fetch(`${OSRM}${caminho}`);
        const j = await r.json();
        if (j.code !== 'Ok') throw new Error(`${j.code}: ${j.message}`);
        return j;
      } catch (e) {
        if (tentativa >= 3) throw e;
        await new Promise((ok) => setTimeout(ok, 2000 * tentativa));
      }
    }
  }
  const encaixe = async (p, rumo) => {
    const q = rumo == null ? '' : `&bearings=${Math.round(rumo) % 360},${ABERTURA}`;
    try {
      const j = await get(`/nearest/v1/driving/${ponto(p)}?number=1${q}`);
      return j.waypoints[0].distance;
    } catch { return Infinity; }
  };

  // 1) Encaixe de cada praça na malha e qual convenção de "direction" o mapa usa no Brasil:
  //    sentido do trânsito ou o oposto. Decide pelas praças em pista de mão única, onde só um dos dois encaixa.
  const testes = [];
  for (let k = 0; k < todas.length; k += 16) {
    testes.push(...await Promise.all(todas.slice(k, k + 16).map(async (p) => {
      if (p.direcao == null) return { livre: await encaixe(p, null) };
      return { igual: await encaixe(p, p.direcao), oposto: await encaixe(p, p.direcao + 180) };
    })));
  }
  let soIgual = 0, soOposto = 0;
  for (const t of testes) {
    if (t.livre != null) continue;
    if (t.igual <= ENCAIXE_M && t.oposto > 3 * ENCAIXE_M) soIgual++;
    if (t.oposto <= ENCAIXE_M && t.igual > 3 * ENCAIXE_M) soOposto++;
  }
  const convencao = soOposto >= soIgual ? 'oposto' : 'igual';
  const pracas = [];
  let foraDaVia = 0, contraditas = 0;
  const descartadas = [];
  todas.forEach((p, k) => {
    const t = testes[k];
    let rumo = null;
    if (t.livre != null) {
      if (t.livre > ENCAIXE_M) { foraDaVia++; descartadas.push(p.id); return; }
    } else {
      const pref = convencao === 'oposto' ? ['oposto', p.direcao + 180] : ['igual', p.direcao];
      const outra = convencao === 'oposto' ? ['igual', p.direcao] : ['oposto', p.direcao + 180];
      if (t[pref[0]] <= ENCAIXE_M) rumo = pref[1] % 360;
      else if (t[outra[0]] <= ENCAIXE_M) { rumo = outra[1] % 360; contraditas++; }
      else { foraDaVia++; descartadas.push(p.id); return; }
    }
    pracas.push({ ...p, rumo, chave: chaveNome(p) });
  });
  const P = pracas.length;
  const rumos = (lista) => lista.map((p) => (p.rumo == null ? '' : `${Math.round(p.rumo)},${ABERTURA}`));

  // 2) Tabela praças -> todas as cidades, guardada por destino (d * P + p) para o laço ficar rápido.
  const tPB = new Float32Array(N * P).fill(Infinity), dPB = new Float32Array(N * P).fill(Infinity);
  for (let p0 = 0; p0 < P; p0 += BLOCO_P) {
    const ps = pracas.slice(p0, p0 + BLOCO_P);
    for (let d0 = 0; d0 < N; d0 += BLOCO_C) {
      const cs = cidades.slice(d0, d0 + BLOCO_C);
      const coords = [...ps, ...cs].map(ponto).join(';');
      const b = [...rumos(ps), ...cs.map(() => '')].join(';');
      const j = await get(`/table/v1/driving/${coords}?sources=${seq(0, ps.length)}&destinations=${seq(ps.length, cs.length)}&bearings=${b}&annotations=duration,distance&skip_waypoints=true`);
      ps.forEach((_, a) => cs.forEach((_, c) => {
        const t = j.durations[a][c], m = j.distances[a][c];
        if (t != null) { tPB[(d0 + c) * P + p0 + a] = t; dPB[(d0 + c) * P + p0 + a] = m; }
      }));
    }
  }

  // 3) Por lote de origens: tabela origens -> praças.
  async function deOrigens(lote) {
    const t = lote.map(() => new Float64Array(P).fill(Infinity)), m = lote.map(() => new Float64Array(P).fill(Infinity));
    for (let p0 = 0; p0 < P; p0 += BLOCO_P) {
      const ps = pracas.slice(p0, p0 + BLOCO_P);
      const coords = [...lote, ...ps].map(ponto).join(';');
      const b = [...lote.map(() => ''), ...rumos(ps)].join(';');
      const j = await get(`/table/v1/driving/${coords}?sources=${seq(0, lote.length)}&destinations=${seq(lote.length, ps.length)}&bearings=${b}&annotations=duration,distance&skip_waypoints=true`);
      lote.forEach((_, n) => ps.forEach((_, k) => {
        if (j.durations[n][k] != null) { t[n][p0 + k] = j.durations[n][k]; m[n][p0 + k] = j.distances[n][k]; }
      }));
    }
    return lote.map((_, n) => ({ t: t[n], m: m[n] }));
  }

  const resumo = { pares: 0, comPedagio: 0, semTarifaCarro: 0, semTarifaEixo: 0, folga: [0, 0, 0], usoPraca: new Uint32Array(P) };
  mkdirSync(new URL('../out/pedagio/', import.meta.url), { recursive: true });
  mkdirSync(new URL('../out/pedagio-pracas/', import.meta.url), { recursive: true });

  // 4) Uma origem: devolve o arquivo .bin dela. durs/dists = linha exata da matriz (segundos, metros).
  function calcular(origem, o, durs, dists, ap) {
    const ordem = Array.from({ length: P }, (_, k) => k).filter((k) => ap.t[k] < Infinity).sort((x, y) => ap.t[x] - ap.t[y]);
    const K = ordem.length;
    const idx = Int32Array.from(ordem), tA = Float64Array.from(ordem, (k) => ap.t[k]), mA = Float64Array.from(ordem, (k) => ap.m[k]);
    const buf = Buffer.alloc(N * 5);
    const achadas = [], lista = [];
    for (let d = 0; d < N; d++) {
      const tab = durs[d], mab = dists[d];
      if (d === o) { buf.writeUInt16LE(0, d * 2); buf.writeUInt16LE(0, N * 2 + d * 2); buf[N * 4 + d] = 0; continue; }
      if (tab == null) { buf.writeUInt16LE(SEM, d * 2); buf.writeUInt16LE(SEM, N * 2 + d * 2); buf[N * 4 + d] = 255; continue; }
      resumo.pares++;
      achadas.length = 0;
      const base = d * P;
      for (let k = 0; k < K; k++) {
        if (tA[k] > tab + TOL_S) break;
        const p = idx[k];
        const folga = tA[k] + tPB[base + p] - tab;
        if (folga > TOL_S || folga < -TOL_S) continue;
        if (Math.abs(mA[k] + dPB[base + p] - mab) > TOL_M) continue;
        achadas.push(p);
        resumo.folga[Math.abs(folga) <= 0.5 ? 0 : Math.abs(folga) <= 1.5 ? 1 : 2]++;
      }
      let carro = 0, eixo = 0, n = 0, variavel = false;
      const inicioLista = lista.length;
      for (let i = 0; i < achadas.length; i++) {
        const pr = pracas[achadas[i]];
        // Isento quando a rota passa por outra praça que já cobra o trecho (tabela de correções).
        if (pr.isento_se && achadas.some((q) => pr.isento_se.includes(pracas[q].id))) continue;
        // Mesmo nome a menos de 5 km de uma praça já contada, ou mesmo grupo de cobrança (tabela de
        // correções): é a mesma cobrança.
        let repetida = false;
        for (let j = 0; j < i && !repetida; j++) {
          const q = pracas[achadas[j]];
          if (pr.grupo && q.grupo === pr.grupo) repetida = true;
          else if (pr.chave && q.chave === pr.chave && metros(q, pr) < 5000) repetida = true;
          // Cabines de faixas paralelas da mesma praça (empatam no tempo): uma cobrança só.
          else if (metros(q, pr) < 500) repetida = true;
        }
        if (repetida) continue;
        n++;
        lista.push(achadas[i]);
        if (pr.variavel) variavel = true;
        resumo.usoPraca[achadas[i]]++;
        carro = carro == null || pr.carro == null ? null : carro + pr.carro;
        eixo = eixo == null || pr.eixo == null ? null : eixo + pr.eixo;
      }
      // Mais de 126 praças não cabe no byte de contagem: lista cortada e valor desconhecido (nunca aconteceu).
      if (n > 126) { lista.length = inicioLista + 126; carro = null; eixo = null; }
      if (n) resumo.comPedagio++;
      if (carro == null) resumo.semTarifaCarro++;
      if (eixo == null) resumo.semTarifaEixo++;
      const cent = (v) => (v == null || Math.round(v * 100) >= SEM ? SEM : Math.round(v * 100));
      buf.writeUInt16LE(cent(carro), d * 2);
      buf.writeUInt16LE(cent(eixo), N * 2 + d * 2);
      buf[N * 4 + d] = Math.min(126, n) + (variavel ? 128 : 0);
    }
    writeFileSync(new URL(`../out/pedagio/${origem.slug}.bin`, import.meta.url), buf);
    writeFileSync(new URL(`../out/pedagio-pracas/${origem.slug}.bin`, import.meta.url), Buffer.from(Uint16Array.from(lista).buffer));
  }

  function finalizar() {
    const meta = {
      gerado: new Date().toISOString(),
      base_osm: process.env.OSM_DATA || null,
      cidades: N,
      cidades_hash: createHash('sha256').update(cidades.map((c) => c.slug).join('\n')).digest('hex').slice(0, 16),
      convencao_direction: convencao,
      tolerancia: { segundos: TOL_S, metros: TOL_M },
      pracas_osm: todas.length, pracas_usadas: P, fora_da_via: foraDaVia, fora_da_via_ids: descartadas, sentido_contraditorio: contraditas,
      decisao_sentido: { so_igual: soIgual, so_oposto: soOposto },
      pares: resumo.pares, com_pedagio: resumo.comPedagio,
      sem_tarifa_carro: resumo.semTarifaCarro, sem_tarifa_eixo: resumo.semTarifaEixo,
      folga_segundos: { ate_0_5: resumo.folga[0], ate_1_5: resumo.folga[1], acima: resumo.folga[2] },
      fonte: 'Dados © colaboradores do OpenStreetMap (ODbL)',
      pracas: pracas.map((p, k) => ({
        id: p.id, nome: p.nome, operador: p.operador, tipo: p.tipo, lat: p.lat, lon: p.lon,
        carro: p.carro, eixo: p.eixo, variavel: Boolean(p.variavel), grupo: p.grupo || null, isento_se: p.isento_se || null, fonte: p.fonte || null, rumo: p.rumo, conferido: p.conferido, pares: resumo.usoPraca[k],
      })),
    };
    writeFileSync(new URL('../out/pedagio.json', import.meta.url), JSON.stringify(meta));
    const { pracas: _, ...curto } = meta;
    return curto;
  }

  console.log(`Pedágio: ${P} praças na malha (${foraDaVia} fora da via, convenção "${convencao}": ${soIgual} igual x ${soOposto} oposto)`);
  return { P, deOrigens, calcular, finalizar };
}
