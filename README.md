# Matriz rodoviária

Distâncias, tempos e pedágio estimado entre os municípios brasileiros, calculados com
[OSRM](https://project-osrm.org/) sobre o mapa do OpenStreetMap.

## Como gerar

Actions > **Gerar matriz** > Run workflow. Com `so` vazio, calcula todas as origens (algumas horas).
Com `so` preenchido (slugs separados por vírgula), calcula só essas origens.

O resultado sai como artefato temporário e criptografado.

| Arquivo | O que faz |
| --- | --- |
| `data/municipios.csv`, `data/estados.csv` | Municípios do IBGE com coordenadas da sede ([kelvins/municipios-brasileiros](https://github.com/kelvins/municipios-brasileiros)) |
| `scripts/cidades.mjs` | Gera `data/cidades.json` (ordem das colunas da matriz) |
| `scripts/matriz.mjs` | Pergunta ao OSRM e grava um arquivo por cidade de origem |
| `scripts/conferir.mjs` | Confere pares conhecidos e conta valores suspeitos |
| `scripts/pracas.mjs` | Lê as praças de pedágio do OSM e a tarifa da tag `charge`, com as correções de `data/pedagio-correcoes.csv` |
| `scripts/pedagio.mjs` | Calcula o pedágio de cada par junto com a matriz |
| `scripts/conferir-pedagio.mjs` | Compara o pedágio calculado com rotas do OSRM numa amostra de pares |
| `scripts/conferir-tarifas.mjs` | Compara as tarifas com as fontes oficiais de `data/pedagio-fontes.csv` |

O formato dos arquivos está no começo de `scripts/matriz.mjs` e `scripts/pedagio.mjs`.

### Tarifas

`data/pedagio-correcoes.csv` traz correções conferidas na fonte: `tarifa` troca valores, nome ou operador;
`ignorar` tira a praça; `nova` acrescenta uma praça que falta no mapa (id negativo, lat, lon e direção na
convenção da tag `direction`).

`data/pedagio-fontes.csv` lista, por concessionária, a página oficial de tarifas, o mês ou dia/mês do reajuste,
a data da tabela oficial conferida (aaaa-mm-dd) e os valores de carro. Para conferir:

1. `node scripts/pracas.mjs && node scripts/conferir-tarifas.mjs` aponta praças com tarifa fora da tabela,
   reajustes depois da última conferência e operadores sem fonte.
2. Para cada aviso, acertar `pedagio-fontes.csv` e, onde o mapa estiver errado, `pedagio-correcoes.csv`.
3. Gerar a matriz de novo.

O pedágio é uma estimativa a partir das tarifas do OpenStreetMap e das correções acima.

## Rodar localmente

Com um OSRM já no ar (ou `scripts/gerar.sh` numa máquina Linux com Docker):

```sh
node scripts/cidades.mjs
OSRM_URL=http://127.0.0.1:5000 SO=osasco-sp,campinas-sp node scripts/matriz.mjs
node scripts/conferir.mjs
```

Dados do mapa © colaboradores do OpenStreetMap, licença [ODbL](https://opendatacommons.org/licenses/odbl/).
