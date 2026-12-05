// Regras de quais praças achadas numa rota cobram de fato. Usadas pelo cálculo (pedagio.mjs) e pela
// conferência (conferir-pedagio.mjs), para os dois contarem igual.

export const metros = (a, b) => {
  const r = (x) => (x * Math.PI) / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lon - a.lon) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
};
export const chaveNome = (nome) => String(nome || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// Nomes genéricos não servem para juntar praças pelo nome.
const GENERICO = /^(pedagio|praca|praca de pedagio|pedagio free flow|free flow|portico|portico de pedagio|portico free flow|cabine|cabines|toll|toll booth)( \d+)?$/;

// achadas: praças na ordem da rota (objetos com id, nome, lat, lon, carro, grupo?, isento_se?).
// Devolve as que cobram:
// - isento_se: não cobra se a rota passa por uma das praças listadas (ex.: free flow da Dutra x Arujá);
// - mesmo grupo de cobrança, mesmo nome (não genérico) a menos de 5 km, ou qualquer praça a menos de
//   500 m (cabines de faixas paralelas): é uma cobrança só, e fica a de tarifa maior (desconhecida vence,
//   para nunca subestimar);
// - tarifa zero para carro e caminhão (cobrança suspensa ou concessão encerrada, ex.: Sapucaia na BR-393,
//   antiga praça de Cristalina na BR-040): não conta como praça. Praça sem_valor (cobra sem tarifa oficial)
//   conta, com valor zero.
export function cobradas(achadas) {
  const ids = new Set(achadas.map((p) => p.id));
  const out = [];
  // Praça com tarifa zero para carro e caminhão (cobrança suspensa) sai antes de juntar: assim não esconde uma
  // praça sem valor oficial (sem_valor) ou outra praça de verdade a menos de 500 m.
  for (const p of achadas.filter((x) => x.sem_valor || !(x.carro === 0 && !x.eixo))) {
    if (p.isento_se && p.isento_se.some((x) => ids.has(x))) continue;
    const ch = chaveNome(p.nome);
    // Praça sem valor oficial nunca se junta com praça com tarifa (o aviso sumiria).
    const k = out.findIndex((q) => Boolean(q.sem_valor) === Boolean(p.sem_valor) && ((p.grupo && q.grupo === p.grupo)
      || (ch && !GENERICO.test(ch) && chaveNome(q.nome) === ch && metros(q, p) < 5000)
      || metros(q, p) < 500));
    if (k < 0) { out.push(p); continue; }
    const q = out[k];
    if (q.carro != null && (p.carro == null || p.carro > q.carro)) out[k] = p;
  }
  return out;
}
