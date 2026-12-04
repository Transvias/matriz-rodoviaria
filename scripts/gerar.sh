#!/usr/bin/env bash
# Gera a matriz completa numa máquina Linux qualquer com Docker, Node 20+ e osmium-tool.
# Usado pelo workflow "Gerar matriz (Google Cloud)"; serve também para rodar à mão num servidor.
# Precisa de ~32 GB de memória (ou 16 GB + swap) e ~40 GB de disco em $OSM_DIR.
#
#   OSM_DIR=/mnt/osm SO=osasco-sp,campinas-sp scripts/gerar.sh
#
# Saída: out/matriz.tar.gz (matriz/<slug>.bin + cidades.json + pedagio/<slug>.bin + pedagio.json).

set -euo pipefail
cd "$(dirname "$0")/.."

OSM_DIR=${OSM_DIR:-/mnt/osm}
OSRM_IMAGE=${OSRM_IMAGE:-ghcr.io/project-osrm/osrm-backend:v5.27.1}
mkdir -p "$OSM_DIR"

echo "== Mapa"
curl -sSfL -o "$OSM_DIR/brasil.osm.pbf" https://download.geofabrik.de/south-america/brazil-latest.osm.pbf
osmium tags-filter "$OSM_DIR/brasil.osm.pbf" \
  w/highway=motorway,motorway_link,trunk,trunk_link,primary,primary_link,secondary,secondary_link,tertiary,tertiary_link,unclassified,residential,road,service \
  w/route=ferry \
  r/type=restriction -o "$OSM_DIR/vias.osm.pbf" --overwrite
# Pedágio: se algo falhar, a matriz segue sem pedágio.
rm -f out/pracas.json "$OSM_DIR/pracas.geojsonseq"
osmium fileinfo -g header.option.osmosis_replication_timestamp "$OSM_DIR/brasil.osm.pbf" > "$OSM_DIR/osm_data.txt" || true
{ osmium tags-filter "$OSM_DIR/brasil.osm.pbf" n/barrier=toll_booth n/highway=toll_gantry -R -o "$OSM_DIR/pracas.osm.pbf" --overwrite \
  && osmium export "$OSM_DIR/pracas.osm.pbf" -f geojsonseq -u type_id -x print_record_separator=false -o "$OSM_DIR/pracas.geojsonseq" --overwrite; } \
  || echo "Aviso: não deu para extrair as praças de pedágio."
rm -f "$OSM_DIR/brasil.osm.pbf" "$OSM_DIR/pracas.osm.pbf"
if [ -f "$OSM_DIR/pracas.geojsonseq" ]; then
  PRACAS="$OSM_DIR/pracas.geojsonseq" node scripts/pracas.mjs || { echo "Aviso: leitura das praças falhou, matriz sem pedágio."; rm -f out/pracas.json; }
fi

echo "== OSRM"
free -h
docker run --rm -v "$OSM_DIR:/data" "$OSRM_IMAGE" osrm-extract -p /opt/car.lua /data/vias.osm.pbf
docker run --rm -v "$OSM_DIR:/data" "$OSRM_IMAGE" osrm-partition /data/vias.osrm
docker run --rm -v "$OSM_DIR:/data" "$OSRM_IMAGE" osrm-customize /data/vias.osrm
rm "$OSM_DIR/vias.osm.pbf"
docker rm -f osrm >/dev/null 2>&1 || true
docker run -d --name osrm -p 5000:5000 -v "$OSM_DIR:/data" "$OSRM_IMAGE" \
  osrm-routed --algorithm mld --max-table-size 10000 /data/vias.osrm
for i in $(seq 1 120); do curl -sf "http://127.0.0.1:5000/route/v1/driving/-46.63,-23.55;-47.06,-22.90" >/dev/null && break; sleep 5; done

echo "== Matriz"
# Pedágio sempre recalculado do zero (os índices de pedagio-pracas dependem do pedagio.json da rodada).
rm -rf out/pedagio out/pedagio-pracas out/pedagio.json out/pedagio-conferencia.txt
if [ -n "$(ls out/matriz 2>/dev/null)" ]; then
  echo "Aviso: out/matriz já tem arquivos (rodada retomada): o pedágio sai só para as origens que faltam e o Publicar vai ignorá-lo. Apague out/matriz para ter pedágio."
fi
node scripts/cidades.mjs
OSM_DATA=$(cat "$OSM_DIR/osm_data.txt" 2>/dev/null || true) node scripts/matriz.mjs
node scripts/conferir.mjs
node scripts/conferir-pedagio.mjs || echo "Conferência do pedágio falhou (a matriz segue)."
docker rm -f osrm >/dev/null

rm -rf out/pacote && mkdir -p out/pacote/matriz
cp out/matriz/*.bin out/pacote/matriz/
cp data/cidades.json out/pacote/
# Pedágio só entra completo (as três partes); senão o pacote sai só com a matriz.
if [ -d out/pedagio ] && [ -d out/pedagio-pracas ] && [ -f out/pedagio.json ]; then
  cp -r out/pedagio out/pedagio-pracas out/pedagio.json out/pacote/
  cp out/pedagio-conferencia.txt out/pacote/ || true
fi
tar -czf out/matriz.tar.gz -C out/pacote .
ls -lh out/matriz.tar.gz
