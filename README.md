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

### PM2,5 CAMS local

Para processar arquivos CAMS Global NetCDF já baixados, sem acessar a rede,
coloque-os em `tmp_cams/` e execute:

```powershell
python scripts\build_cams_layer.py
```

Use `--input-dir` e `--output-dir` para outras pastas; `--threshold 15
--threshold 25` define os limiares diários em µg/m³. Por padrão são 15 e 25.
O índice `data/cams/pm25.json` contém grade, médias diárias, número de horas
válidas por célula, dias válidos e estatísticas por limiar. Os arquivos
referenciados em `data/cams/horas/` contêm séries horárias, valores em ordem
de linhas da grade e ciclos UTC. Os arquivos de entrada não são copiados.

O histórico acumula os 90 dias locais até o último horário válido disponível,
inclusive previsões, e usa o ciclo mais recente quando há sobreposição. Médias
parciais ficam visíveis com sua cobertura, mas somente dias com 24 valores por
célula entram nas contagens; um dia incompleto ou ausente interrompe sequências.
Os dados são estimativas modeladas na grade original de 0,4° (~40 km), não
medições pontuais nem resultados na resolução de 5 km. Não são uma avaliação
de conformidade. O pipeline local não publica automaticamente a camada no site.

### Análises locais CAMS ADS

Para processar arquivos ADS já baixados, sem acesso à rede, organize-os em
subpastas `pm2p5`, `omaod550` e `bcaod550` e execute:

```powershell
python scripts\process_cams.py --input-dir D:\CAMS_POLOWEB\historico_45d
python -m pytest tests\test_process_cams.py tests\test_cams_processor.py
```

Uma nova execução com `--input-dir` apontando para ciclos recentes mescla as
horas ao histórico, sem duplicação. Os produtos ficam em
`data/cams_analises/`, separado do pipeline operacional acima; `--output-dir`
permite mudar o destino. `indice.json` identifica os arquivos JSON da série
diária de PM2,5, da frequência de fumaça, da previsão instantânea e da série
horária de PM2,5 em `products`, além dos arquivos
de estado horário compactado em `hourly_files`. Preserve o índice **e todos os
arquivos referenciados** para atualizar incrementalmente; os NetCDF de entrada
não são copiados. O estado mantém até 90 dias locais e pode ser volumoso.

As médias usam dias civis completos em Manaus e exigem 24 valores válidos por
célula; valores indisponíveis são `null`. Para cada janela de 3, 5, 15, 30 e
45 dias, o produto informa `available_days` e `frequency_percent`: percentual
de dias com média diária de AOD de matéria orgânica mais carbono negro
estritamente maior que 0,15. Quando falta algum dia ou valor, a frequência da
célula é `null`. Os produtos são estimativas modeladas na resolução nativa
de 0,4° (~40 km), não medições de 5 km. O indicador de aerossóis não comprova
trajetória ou origem da fumaça. Este comando local não faz download nem
publica os arquivos; a atualização automatizada é descrita abaixo.

PM2,5 é ajustado globalmente como `max(0, 1.643567614797325 × CAMS +
3.0939361598146284)` em µg/m³, após a média diária ou para cada estimativa
horária. Os coeficientes foram calibrados por mínimos quadrados com 10.112 pares
de 01/01 a 21/10/2026, usando médias diárias do CAMS NRT a cada três horas e o
maior valor diário dos canais A e B PurpleAir. A aplicação aos horários e
previsões é uma extrapolação da calibração diária, sem validação horária; o POLO
usa CAMS ADS horário e ciclo de 00 UTC, não a mesma amostragem do ajuste.
O ajuste não transforma estimativas em medições nem substitui validação local.
O histórico horário interno permanece bruto, evitando ajuste repetido; a
frequência de fumaça OM+BC não é alterada. O primeiro processamento completo
recalcula os produtos armazenados; até então, produtos antigos são identificados
como não ajustados. A atualização horária exige esse processamento completo.

A aba “Qualidade do ar” da interface apresenta a concentração diária de PM2,5
e a frequência de corredores modelados em janelas de 3, 5, 15, 30 e 45 dias,
com três dias selecionados inicialmente no corredor de fumaça.
Na concentração de PM2,5, o padrão é a hora atual automática; ao entrar na
análise, a série horária é carregada e o mapa avança a cada hora com as previsões
CAMS já disponíveis, mesmo sem nova coleta. Se faltar o horário atual, o mapa
informa a ausência sem substituí-lo por outro horário. O seletor também permite
escolher uma hora fixa, navegar pelas datas e horas anteriores ou futuras, ou
voltar à média diária. As setas selecionam a hora anterior ou seguinte, inclusive
entre datas; lacunas dentro do período aparecem como indisponíveis, sem substituição.
a faixa também pode ser arrastada com mouse ou toque. Na média diária, o seletor de mês e ano e os cartões
roláveis permitem escolher dias com dados. As setas selecionam o dia anterior
ou seguinte, inclusive entre meses, e a faixa pode ser arrastada sem barra
visível. Dias ausentes são identificados, sem substituição. Navegar entre meses
não muda o mapa até selecionar um dia. A data mais recente acompanha novas atualizações, enquanto uma data
histórica permanece selecionada. Se seus dados desaparecerem, o mapa informa
a indisponibilidade sem substituí-la. A consulta lateral continua apresentando
o dia mais recente e o cartão mantém a média das últimas 12 horas, identificando
separadamente o valor histórico selecionado no mapa. Horários sem dados ficam indisponíveis e o botão “Voltar
à hora atual automática” retoma o avanço. O gráfico aberto avança a cada hora;
ambos preservam lacunas quando as previsões se esgotam.
Mapa e cartão identificam o horário; suas faixas são indicativas, não
classificações diárias. A consulta lateral continua sendo diária.
Os produtos ficam em `data/cams_analises/` e são identificados no mapa como
estimativas CAMS Global na grade nativa de 0,4°, não como medições pontuais.
No painel lateral, o gráfico diário acrescenta, quando disponível para o dia
atual em Manaus, o último horário válido da previsão instantânea de PM2,5.
A barra hachurada não é média diária; sua cor é apenas indicativa, não uma
avaliação diária. No cartão do mapa, o gráfico mostra até 24 estimativas
horárias passadas e até 23 horas futuras disponíveis, com uma marca para o
momento atual e linha tracejada para previsões. Horários ausentes permanecem
como lacunas. A média exibida no cartão usa as 12 estimativas até a hora atual
e só é exibida com todos os valores válidos; sua faixa é apenas indicativa, não
uma classificação diária. Não se trata de medições ou médias horárias.
Horários futuros não entram no produto instantâneo nem nas estatísticas
diárias, que também excluem o dia civil ainda em andamento. Índices antigos
com a série horária versão 1 continuam legíveis sem previsão futura.

### Atualização CAMS

O workflow `.github/workflows/update_cams.yml` solicita os três ciclos UTC mais
recentes, incluindo o dia corrente, às 08h30 e 13h30 UTC. A atualização depende
da disponibilidade dos dados no ADS; falhas da coleta interrompem o workflow.
Às HH:15 UTC, o mesmo workflow restaura somente os arquivos horários recentes
do histórico e publica as estimativas já baixadas cujo horário válido passou,
sem repetir a coleta ADS ou recalcular os produtos diários. Se não houver novos
dados, não publica outro snapshot. O ciclo solicitado é o das 00h UTC, com passos de 0 a 47 horas. O horizonte
solicitado cobre a próxima coleta programada em condições normais, mas não garante
disponibilidade caso haja atrasos ou falhas. Após o último horário disponível,
o mapa e o gráfico mantêm lacunas até chegar uma nova previsão.
O histórico incremental e os produtos são armazenados em releases mensais
`polo-cams-AAAA-MM`, sem substituir a release operacional `polo-data-*`. O
índice de cada snapshot só é publicado depois dos arquivos referenciados; o
Pages restaura apenas os produtos públicos na atualização térmica agendada e na
publicação completa. Com a análise ativa e a página visível, o mapa verifica o
índice a cada dez minutos e atualiza os produtos diários quando mudam; o gráfico
aberto atualiza a série horária. Falhas são informadas sem apagar os dados
anteriores.
A limpeza remove somente arquivos de snapshots horários com mais de sete dias,
preservando os produtos atuais e os oito mais recentes de cada tipo. Os snapshots
diários e o histórico horário usado no processamento não são removidos por ela.
A publicação e os agendamentos podem sofrer atrasos.
O recorte ADS usa
`[20.0, -95.0, -60.0, -25.0]`, equivalente ao limite travado da América do Sul
no canvas em `[norte, oeste, sul, leste]`. Arquivos brutos são temporários em
`/tmp/cams_raw` no GitHub Actions e não são versionados.

Configure apenas os Repository Secrets `CDSAPI_URL` e `CDSAPI_KEY`. Não coloque
credenciais no repositório ou nos arquivos de configuração. Para processar
manualmente duas datas recentes:

```powershell
python scripts\update_cams_ads.py --output-dir D:\CAMS_POLOWEB\cams_raw --start 2026-12-12 --end 2026-12-13
python scripts\process_cams.py --input-dir D:\CAMS_POLOWEB\cams_raw --output-dir data\cams_analises
```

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
