# Matriz de distâncias Transvias

Distâncias rodoviárias entre os 5.571 municípios brasileiros, usadas pela página
www.transvias.com.br/distancias. Calculadas com [OSRM](https://project-osrm.org/) sobre o mapa do
OpenStreetMap, uma vez a cada 6 a 12 meses.

O repositório é público para usar as máquinas maiores e gratuitas do GitHub Actions. Aqui só ficam os
scripts e a lista pública de municípios do IBGE.

## Como gerar

Actions > **Gerar matriz** > Run workflow.

- Com `so` vazio, calcula todas as origens (algumas horas). Com `so` preenchido (slugs separados por
  vírgula), calcula só essas origens, para teste.
- O resultado sai como artefato `matriz` (`matriz.tar.gz.enc`: o `matriz.tar.gz` com `matriz/<slug>.bin` +
  `cidades.json`, criptografado com o secret `MATRIZ_CHAVE`, porque artefato de repositório público pode ser
  baixado por qualquer conta), apagado em 3 dias. A matriz pronta é guardada fora deste repositório: no repositório do site, rode o
  workflow **Publicar** informando o número desta rodada (o da URL `.../actions/runs/<número>`).

Refazer a cada 6 a 12 meses, ou quando abrir uma rodovia importante.

| Arquivo | O que faz |
| --- | --- |
| `data/municipios.csv`, `data/estados.csv` | Municípios do IBGE com coordenadas da sede ([kelvins/municipios-brasileiros](https://github.com/kelvins/municipios-brasileiros)) |
| `scripts/cidades.mjs` | Gera `data/cidades.json` com o slug no formato do portal (`santa-barbara-doeste-sp`) |
| `scripts/matriz.mjs` | Pergunta ao OSRM e grava `out/matriz/<slug>.bin`, um arquivo por cidade de origem |
| `scripts/conferir.mjs` | Imprime pares conhecidos e conta valores suspeitos |
| `scripts/pracas.mjs` | Lê as praças de pedágio do OSM (`barrier=toll_booth`, `highway=toll_gantry`) e a tarifa da tag `charge` |
| `scripts/pedagio.mjs` | Calcula, junto com a matriz, o pedágio de cada par (usado por `matriz.mjs`) |
| `scripts/conferir-pedagio.mjs` | Compara o pedágio calculado com rotas do OSRM para uma amostra de pares |
| `scripts/conferir-tarifas.mjs` | Compara as tarifas (mapa + correções) com as fontes oficiais de `data/pedagio-fontes.csv` |

Formato de cada `<slug>.bin` (N = número de cidades, na ordem de `cidades.json`), little-endian:
N valores `Uint16` com a distância em km, depois N valores `Uint16` com o tempo em minutos.
`0xFFFF` = sem rota. São ~22 KB por cidade.

Pedágio, em `pedagio/<slug>.bin` (mesma ordem): N `Uint16` com o pedágio de carro em centavos,
N `Uint16` com o pedágio por eixo de caminhão em centavos e N `Uint8` com o número de praças (+128 se
alguma praça tem tarifa que muda com horário ou dia). `0xFFFF` = sem rota, alguma praça da rota sem essa
tarifa no mapa ou total acima de R$ 655; 255 = sem rota. `pedagio-pracas/<slug>.bin` lista as praças de
cada rota (posição em `pedagio.json`). Correções conferidas na fonte ficam em `data/pedagio-correcoes.csv`
(`tarifa` troca valores, nome ou operador; `ignorar` tira a praça; `nova` acrescenta uma praça ou pórtico que falta no mapa,
com id negativo, lat, lon e direção na convenção da tag `direction`). Uma praça conta
quando ir da origem até ela e dela ao destino leva o mesmo tempo e a mesma distância que a rota direta; praças
com a tag `direction` só contam no sentido certo. Praça com tarifa zero para carro e caminhão (cobrança suspensa) não conta. `pedagio.json` traz as praças usadas e um resumo. É uma
estimativa: a tarifa é a que está no OpenStreetMap.

### Atualização mensal das tarifas

`data/pedagio-fontes.csv` lista, por concessionária, a página oficial de tarifas (ANTT para as federais,
ARTESP ou notícia do reajuste para as estaduais), o mês ou dia/mês do reajuste (vazio = confere ao menos uma vez
por ano), a data da tabela oficial conferida (aaaa-mm-dd; a da página, não a do dia da conferência) e os valores de carro da tabela. Todo mês:

1. `node scripts/pracas.mjs && node scripts/conferir-tarifas.mjs` aponta praças com tarifa fora da tabela,
   concessionárias com reajuste depois da última conferência e operadores ainda sem fonte.
2. Para cada aviso, abrir a fonte, acertar `tarifas_carro` e `conferido` em `pedagio-fontes.csv` e, onde o
   mapa estiver errado, acrescentar a linha `tarifa` (ou `nova`, para praça que falta) em `pedagio-correcoes.csv`.
3. Rodar a matriz de novo.

Para rodar localmente com um OSRM já no ar:

```sh
node scripts/cidades.mjs
OSRM_URL=http://127.0.0.1:5000 SO=osasco-sp,campinas-sp node scripts/matriz.mjs
node scripts/conferir.mjs
```

Dados do mapa © colaboradores do OpenStreetMap, licença [ODbL](https://opendatacommons.org/licenses/odbl/).
