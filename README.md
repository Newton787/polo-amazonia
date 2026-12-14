<div align="center">
  <img src="./POLOAMAZONIA_LOGO.png" alt="Logotipo POLO Amazônia" width="720">
  <p><strong>Plataforma WebGIS para acompanhar focos de calor e outros dados de observação da Amazônia Legal.</strong></p>
  <p><a href="https://newton787.github.io/polo-amazonia/">Acessar o POLO Amazônia</a></p>
</div>

O POLO começou como um plugin de QGIS e evoluiu para uma aplicação web
responsiva. O mapa permite explorar dados por estado, município, Unidade de
Conservação e Terra Indígena.

## O que você encontra

- **Focos de calor:** registros do INPE BDQueimadas dos satélites NOAA-20 e
  NOAA-21, com filtros por janela temporal e território.
- **Anomalias térmicas:** observações GOES-19 para acompanhar agrupamentos de
  anomalias; não são a mesma coisa que focos individuais.
- **Áreas prioritárias:** áreas experimentais de atenção com séries de sete dias,
  tendência recente e cruzamentos com estados, municípios, UCs e TIs.
- **Distribuição espacial:** visualização experimental de padrões de focos.
- **Camadas de contexto:** imagens de satélite, limites territoriais e previsão
  de vento.

## Como interpretar

Os focos de calor são detecções de satélite, não uma contagem de incêndios.
Nuvens, passagens orbitais, cobertura e atrasos podem afetar os registros;
ausência de detecções não comprova ausência de fogo.

Áreas prioritárias e anomalias térmicas têm finalidades diferentes. As áreas
prioritárias são experimentais e não representam perímetros de incêndio ou área
queimada. Áreas sobrepostas podem aparecer em mais de um território; as séries
de cada área referem-se ao envoltório completo, mesmo quando o filtro territorial
é mais específico. Os produtos não são validados para despacho operacional.

## Dados e atualização

Os dados são preparados por pipelines Python no GitHub Actions e publicados com
o GitHub Pages. O workflow **ADNAX** atualiza os produtos diários e as áreas
prioritárias. O workflow **Atualizar anomalia térmica** atualiza a camada
GOES-19 e a previsão de vento.

As fontes incluem INPE BDQueimadas, NOAA GOES-19 e GFS, e mosaicos de satélite do
NASA GIBS. Datas, períodos, fontes e avisos de atualização são apresentados na
interface. A disponibilidade e a frequência podem variar entre produtos.

## Tecnologias

- Interface estática em HTML, CSS e JavaScript, com Leaflet e Chart.js.
- Processamento geoespacial em Python com GeoPandas, Shapely, Rasterio e PyProj.
- Publicação no GitHub Pages e automação no GitHub Actions.

## Executar localmente

Para abrir a interface pela raiz do projeto:

```powershell
python -m http.server 8000 --bind 127.0.0.1
```

Depois, acesse <http://127.0.0.1:8000/>. A aplicação usa caminhos relativos e
precisa dos arquivos de dados em `data/live/`; essa pasta é gerada pelos
pipelines e não é versionada. A interface também carrega bibliotecas externas
por CDN, então o navegador precisa de acesso à internet. Sem os arquivos locais,
algumas análises exibirão o estado de dados indisponíveis.

Para instalar as dependências dos processos Python:

```powershell
python -m pip install -r requirements.txt
```

Os scripts de processamento também dependem das fontes e dos limites
territoriais apropriados, descritos nas opções de cada ferramenta.

Para preparar as médias históricas diárias com arquivos CSV anuais locais
e o GeoPackage territorial operacional, gere primeiro os dados por ano e
depois combine-os (exemplo para o ano corrente de 2026):

```powershell
python scripts\historico_focos_mensais.py --territory data\cache\territorios_operacionais.gpkg --input-dir data\raw --years 2012 2013 2014 2015 2016 2017 2018 2019 2020 2021 2022 2023 2024 2025 --output-dir data\cache\medias-diarias --daily
python scripts\historico_focos_mensais.py --territory data\cache\territorios_operacionais.gpkg --combine data\cache\medias-diarias --current-year 2026 --output-dir data\live --daily
```

Os arquivos `focos_historicos.json` e `focos_medias_diarias.json` são gerados
das mesmas fontes. O segundo contém a soma e os anos válidos por dia
do calendário; para calcular a média de um recorte, divida a soma desse recorte
pelo número de anos. São incluídos apenas meses com a cobertura exigida pela
série mensal; 29 de fevereiro usa somente anos bissextos válidos. A série usa
NPP-375 até 2020 e NOAA-20 a partir de 2021, das 10h às 22h em Manaus.
Esses satélites não são equivalentes. O processamento requer também a
cobertura UTC do primeiro dia do ano seguinte para fechar dezembro. O workflow
reutiliza agregados anuais e processa anos ausentes antes de publicar.

A série diária do ano corrente é produzida pelo processo de focos operacionais
em `focos_anuais_diarios.json`. Ela usa NOAA-20 na mesma janela local e contém
somente dias até a atualização, incluindo o dia corrente parcial. A interface
exige que essa série corresponda à atualização dos totais mensais.

## Testes

Os testes Python podem ser executados com:

```powershell
python -m pytest
```

Os testes de interface são páginas HTML em `tests/`; abra-as por um servidor
local para executá-los no navegador.

## Estrutura do repositório

- `index.html`, `assets/`: aplicação web e recursos visuais.
- `scripts/`, `tools/`: ingestão, processamento e preparação dos dados.
- `.github/workflows/`: atualização e publicação automatizadas.
- `tests/`: testes Python e páginas de teste da interface.
- `DESIGN_SYSTEM.md`: padrões visuais e interpretação dos produtos.
