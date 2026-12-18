# Design System — POLO

## Princípios

Interface escura, compacta e legível para monitoramento geoespacial. O vermelho é
uma assinatura institucional, não uma classificação de risco. As regras e
paletas dos produtos científicos permanecem independentes da identidade visual.
O nome oficial apresentado na interface é **POLO**; Web POLO e POLOWEB são
designações do projeto, não da marca.

## Tokens

Os tokens globais estão em `assets/css/style.css`, em `:root`:

- `--brand-*`: identidade e interação; `--button-*`: estados dos botões.
- `--bg-*`, `--border-*` e `--text-*`: superfícies, divisórias e tipografia.
- `--status-*`: estados operacionais, sempre acompanhados de texto.
- `--chart-*`: séries de gráficos futuros, sem substituir paletas científicas.
- A distribuição espacial usa as cores de `DISTRIBUTION_LEGEND` em
  `assets/js/grid.js`, compartilhadas com o gerenciador de camadas.
- Os focos operacionais usam os tokens `--fire-*` por faixa de idade, também
  nas legendas. A faixa de 30 a menos de 90 dias usa 65% de opacidade no mapa
  e nos símbolos das legendas; os controles de opacidade da camada continuam
  aplicados separadamente.
- `--shadow-*`, `--radius-*`, `--transition-*` e `--focus-ring`: efeitos,
  dimensões e foco de teclado.
- `--body`, `--display` e `--mono`: Inter, Space Grotesk e JetBrains Mono quando
  instaladas, com alternativas locais. Não é necessário baixar fontes.

O texto secundário usa `#9CA9B9`, e o token de texto discreto foi clareado para
`#A0ADBD` para legibilidade sobre superfícies elevadas. A cor de erro é
`#FF5252` e não deve ser usada isoladamente para comunicar o estado.

## Marca

O cabeçalho usa `assets/img/polo-amazonia-logo.png` e o favicon usa
`assets/img/polo-amazonia-icon.png`. São versões reduzidas dos PNGs transparentes
fornecidos. Não distorcer nem recortar as marcas; preservar
os originais.
No computador, `assets/img/polo-map-logo.png` aparece no canto superior direito
do mapa sem interceptar interações; a marca não é exibida no celular.

## Componentes existentes

- Qualidade do ar: a consulta por clique apresenta estado, município,
  coordenadas e histórico diário da célula CAMS mais próxima, como estimativa
  modelada em Manaus, não medição pontual.
  Quando presente nos metadados, identificar o ajuste global de PM2,5 ao
  PurpleAir no painel, no cartão e na legenda; explicar que sua aplicação
  horária e à previsão extrapola a calibração diária. Produtos legados sem
  ajuste devem permanecer identificados como brutos. A classificação textual
  usa as faixas em µg/m³: [0, 25), [25, 50), [50, 75), [75, 125) e [125, ∞),
  respectivamente Bom, Moderado, Ruim, Muito ruim e Péssimo. O mapa e sua
  legenda usam as mesmas faixas e cores do cartão; cada segmento da legenda
  apresenta o intervalo com limites explícitos. O cartão no mapa mostra a
  média das últimas 12 estimativas horárias, com faixa indicativa, frequência
  de fumaça em cinco dias e gráfico das últimas 24 horas e previsão. A média
  só é exibida quando as 12 estimativas estão disponíveis. O painel lateral
  mostra variação diária, referência OMS, sete dias de PM2,5 e resumo dos 15 dias
  completos. Períodos incompletos não são apresentados como estatísticas completas;
  a referência OMS de 24
  horas corresponde ao percentil 99 anual. O gráfico horário distingue as
  últimas 24 estimativas das previsões disponíveis por linha tracejada e uma
  marca para o momento atual; o eixo vertical começa em zero, tem máximo mínimo
  de 150 µg/m³ e cresce conforme os dados. Linhas e pontos usam as cores das
  faixas indicativas, mudando nos limiares; lacunas não são interpoladas e previsões não entram
  na média. Com a análise ativa e a página visível, mapa e gráfico aberto
  verificam atualizações a cada dez minutos; erros são informados sem apagar os
  dados já mostrados. As coordenadas do clique podem ser
  copiadas no cartão; as limitações permanecem na nota técnica do painel. As
  barras diárias usam a mesma classificação textual e paleta da concentração.
  Uma oitava barra hachurada mostra a última previsão instantânea válida de
  hoje em Manaus, quando disponível; a cor é indicativa e não representa uma
  avaliação diária. Informar horário, ausência e distinção da média diária.
  O seletor inicia na hora atual automática e carrega a série CAMS ao abrir a
  análise; o mapa e o gráfico avançam a cada hora usando os quadros disponíveis.
  Os botões de média diária e hora, o seletor de data e a faixa rolável de
  horários permitem consultar dados anteriores e previsões e retornar à hora
  atual. Na faixa horária, as setas selecionam a hora anterior ou seguinte, inclusive
  entre datas; horários ausentes dentro do período são informados sem substituição. Também é
  possível arrastar com mouse ou toque, sem barra visível. Na média diária, um seletor de mês e ano e cartões roláveis de dias
  distinguem as datas disponíveis, indisponíveis e selecionadas. Suas setas
  selecionam dias consecutivos, inclusive entre meses, sem substituir lacunas;
  a faixa permite arraste sem barra visível. Navegar meses não altera o mapa
  até escolher um dia. Horários fixos permanecem selecionados. O mapa, a legenda e o cartão
  identificam o horário e o caráter indicativo da faixa. Horários ausentes
  permanecem identificados como indisponíveis, sem substituição.
  Os dados CAMS são carregados apenas ao selecionar qualidade do ar; a camada
  é desenhada progressivamente para preservar a navegação no celular.
- A análise local de anomalias alterna um único painel entre o recorte territorial
  (resumo, navegação hierárquica e maiores anomalias) e o detalhe do hexágono.
  Mapa, ranking territorial e detalhe usam os mesmos produtos de células e
  territórios, no mesmo período; o parâmetro externo `sim` não altera os dados.
  Em “Onde estão”, o ranking usa posição e barras dos rankings territoriais:
  proporção do maior número de hexágonos por território ou, na lista de
  hexágonos, do maior excesso de focos sobre o limite.
  Em “Maiores anomalias”, cartões expansíveis reutilizam o padrão de áreas
  prioritárias: a minissérie mostra a soma móvel de focos dos últimos 30 dias,
  enquanto o gráfico completo também apresenta o limite.
  Voltar preserva território e filtros. O detalhe combina a série histórica do
  mesmo período com limite e mediana, e a série móvel de 30 dias; a série diária
  só é carregada ao abrir uma célula. A geometria das áreas vem do produto de
  células. Dados indisponíveis aparecem como estado
  explícito, nunca como zero; cobertura incompleta é identificada no mapa e no
  painel. A atualização das 04h30 de Manaus também recompõe os produtos de
  anomalia após o encerramento do dia local.
- Áreas prioritárias: análise regional experimental com dados atuais,
  identificados pelo período UTC e acompanhados de aviso de desatualização. O kernel
  de raio 22 km e limiar 30 usa no mínimo 26 detecções; a área passa quando tem
  três grupos desconectados de hexágonos válidos de 5 km, cada um com pelo menos
  10 detecções no kernel original. O envoltório convexo é área de atenção, não
  perímetro de incêndio. As estatísticas contam focos no envoltório e podem
  sobrepor áreas. O gráfico e a tabela mostram sete dias UTC; a tendência
  compara os últimos três dias completos com os três anteriores, com limites
  de ±20% e indicação de nova atividade quando a base é zero. É tendência de
  registros, não diagnóstico de fogo; a cobertura pode ser incompleta, e FRP
  indisponível não é zero. As séries usam o perímetro fixo daquele resultado;
  os perímetros e identificadores podem mudar em cada atualização.
  A descrição fica em “+info”; a análise regional e o estado dos dados
  permanecem visíveis mesmo com as informações recolhidas.
  A lista apresenta cartões compactos com identificação, área aproximada do
  envoltório em hectares (EPSG:5880), focos em sete dias e tendência textual;
  esse tamanho não representa área queimada. A área selecionada tem destaque e
  rótulo próprios.
  Uma linha discreta mostra os sete valores diários em ordem cronológica e escala
  individual, sem indicar risco. O accordion apresenta a evolução junto ao
  cartão; recolhê-lo desfaz a seleção no mapa, e selecionar no mapa revela o
  cartão correspondente. No computador, quando há cartões antes e depois,
  a rolagem mantém o cartão anterior visível acima da seleção. A tabela
  recolhível mantém os valores UTC e FRP, inclusive dados indisponíveis.
  Ao selecionar uma área, aros numerados mostram apenas os focos no seu
  envoltório nos mesmos sete dias UTC das estatísticas. Os números 1 a 7
  indicam intervalos de 24 horas anteriores ao foco mais recente da área,
  não dias do calendário; as cores vão do vermelho (1) ao azul (7), com
  legenda própria e rótulos circulares de 1d a 7d. Os aros têm diâmetro ilustrativo de 375 m no mapa
  e mudam de tamanho com o zoom; não representam área queimada. A tabela
  recolhível mostra as contagens por faixa relativa. A camada acompanha a
  visibilidade da análise e falhas no carregamento são informadas no cartão.
  A área selecionada mantém apenas o contorno; as demais conservam o preenchimento.
  O ranking territorial conta envoltórios distintos que intersectam estados,
  municípios, UCs e TIs, usando limites operacionais completos e permitindo
  sobreposição; a seleção filtra cartões e mapa. As séries e os focos de cada
  cartão continuam relativos ao envoltório inteiro, não ao recorte territorial.
- Ao entrar, o diálogo de boas-vindas apresenta o propósito e as limitações dos
  dados. “Não mostrar novamente” salva a preferência no navegador; “Sobre o POLO”
  no rodapé permite reabri-lo e alterar essa escolha. Quando o armazenamento
  estiver indisponível, o diálogo informa que a preferência não pode ser salva.
- Cabeçalho e painel: superfícies secundárias, bordas discretas e texto neutro.
- Em focos de calor, os cartões alternam entre pontos, kernel e idade, preservando
  satélite, território, períodos e faixas visíveis. O kernel soma pesos
  quárticos com raio de 0,2° e escala fixa até 1.000; a resolução da tela
  pode alterar a aparência em relação ao QGIS. A rampa contínua vai de
  transparente e roxo escuro a amarelo-claro; intensidades baixas podem ser
  pouco visíveis. Não representa área queimada.
- O modo “Idade dos focos” usa aros e rótulos de 6h, 12h e 1d a 7d, mais
  7d ou mais, conforme a idade relativa ao fim da atualização disponível. Os
  aros têm diâmetro de referência de 0,0025° em longitude (EPSG:4326), variam
  com o zoom e não representam área queimada; os rótulos aparecem apenas
  quando cabem legivelmente. Cada visualização apresenta apenas sua legenda;
  os filtros de idade permanecem disponíveis em Camadas ativas.
- Avisos sobre o mapa possuem fechamento acessível; novas mensagens continuam
  sendo apresentadas e as informações essenciais permanecem nos painéis.
- O botão de localização solicita permissão apenas ao ser acionado e mostra uma
  posição pontual e o raio de precisão informado pelo aparelho; não acompanha
  deslocamentos automaticamente. A posição é aproximada e pode estar fora da
  área coberta pelo mapa. Ao centralizar, fornecedores de mapas e camadas podem
  receber requisições relativas à área visualizada.
- A exportação de PDF georreferenciado usa página vertical com cabeçalho POLO,
  legenda selecionada e rodapé informativo. Um mapa isolado amplia os limites
  geográficos para preencher toda a área cartográfica, preservando a extensão
  visível original sem corte ou deformação e sem mudar a visualização no painel.
  O mapa é exportado a 300 DPI no desktop e 120 DPI no celular (até 800 px);
  a resolução das imagens de origem pode limitar os detalhes disponíveis.
  A área ampliada é georreferenciada em Web Mercator (EPSG:3857), incluindo referências
  e data de geração. Para os mosaicos diários NASA visíveis, inclui também a
  data selecionada para o centro e o aviso sobre a cobertura. O PDF é um retrato estático, não atualiza os dados e não
  preserva camadas separadas; consulte a precisão do GPS no leitor em campo.
  A exportação informa erros de carregamento ou captura em vez de omitir imagens.
- O relatório territorial usa o modelo A4 com cabeçalho vermelho, texto
  selecionável e gráficos vetoriais. Mantenha cada gráfico com sua legenda e
  interpretação na mesma página, inclusive os 12 meses da série anual. O mapa
  ampliado da capa usa 300 DPI no desktop e 120 DPI no celular (até 800 px).
- Use os mesmos filtros e cálculos do painel, sem mudar a visualização nem
  exigir que o usuário abra cada análise. Distinga dados indisponíveis de
  contagens zeradas e sinalize períodos parciais e produtos desatualizados.
  Na Amazônia Legal, compare estados; no estado, municípios. Para município,
  UC ou TI individual, omita o ranking do território contra si mesmo e distinga
  as detecções na célula inteira das que ficam dentro do limite selecionado.
- Cores semânticas dos gráficos do relatório (`report-layout.js`): vermelho
  `BAR` (`#db4144`) para contagens atuais; tinta `INK` (`#182738`) para média
  móvel e limites, com limites tracejados; cinza `REFERENCE` (`#7b8a9a`) para
  médias históricas e anos anteriores; roxo tracejado (`#80569f`) para mediana;
  azul-petróleo tracejado (`#20718a`) para tendência. Barras parciais são brancas
  com contorno e hachura em `BAR`, e aparecem como “Parcial” na legenda.
  Escalas de contagem usam marcas inteiras a partir de zero. Em qualidade do ar,
  as barras usam as cores das categorias de PM2,5 com contorno mais escuro e a
  referência da OMS de 15 µg/m³ como linha tracejada.
- A legenda do mapa no relatório é capturada com 640 px, textos de pelo menos
  10 px e escala mínima 2. Os textos do PDF usam pelo menos 8 pt; apenas nomes
  longos podem ser reduzidos para caber no espaço disponível.
- A navegação territorial apresenta um botão “+” vermelho na mesma linha do
  caminho. O botão permanece acessível quando o caminho rola.
- Na seleção territorial, o contorno permanece destacado e uma máscara vermelha
  translúcida cobre o exterior da união dos territórios selecionados; o interior
  permanece limpo. Ao limpar a seleção, a máscara desaparece.
- No celular, mantenha o toque sobre um estado ou município para iniciar a
  seleção múltipla; toques seguintes acrescentam territórios do mesmo tipo.
  O mapa não reenquadra durante a seleção. A aba vermelha à esquerda limpa o
  recorte e encerra o modo. A vibração depende do suporte do navegador e aparelho;
  o destaque territorial e a aba indicam o modo mesmo sem vibração.
- O rodapé abre o diálogo “Sobre o criador”, com apresentação, imagem fornecida
  e link externo. O diálogo é rolável em telas pequenas e pode ser fechado pelo
  botão ou pela tecla Escape.
- No computador, o botão circular vermelho abre o gerenciador à esquerda e
  volta à superfície neutra quando aberto. Ele também permite arrastar ou usar
  as setas para ajustar a largura; o mapa ocupa o espaço restante e preserva
  seu centro. No celular, um
  deslize horizontal em qualquer sentido alterna os painéis lado a lado; as
  setas do teclado também permitem alternar. O convite permanece no lugar
  durante o deslize e seus textos acompanham o painel ativo; ele rola
  normalmente na vertical.
  O mapa e a rolagem vertical mantêm suas interações.
- O gerenciador apresenta a base cartográfica e permite adicionar limites
  territoriais publicados, ajustar a opacidade na própria barra e ordenar as
  camadas de referência por arraste vertical ou teclado. Seus controles vermelhos
  usam a mesma cor dos controles selecionados no painel territorial.
  O mínimo da barra fica entre o ícone da legenda e o marcador de visibilidade:
  0% desliga a camada e aumentar a opacidade volta a ligá-la. Ao religar pelo botão, restaura-se a
  última opacidade anterior ao zero. A aba vermelha do X permanece visível
  independentemente da opacidade. Legendas compostas usam um ícone de quadrados
  sobrepostos e exibem as sublegendas numa caixa abaixo da barra; marcadores
  preenchidos indicam itens ligados e contornos indicam itens desligados.
  As legendas territoriais com classes discretas permitem ligar e desligar cada
  classe diretamente no mapa, mantendo contagens e estatísticas inalteradas. A
  exceção é a legenda contínua do kernel, que identifica a intensidade e não
  representa categorias independentes.
  Legendas simples usam a cor correspondente. Tocar ou acionar por teclado o
  ícone da legenda abre a descrição da respectiva camada abaixo da barra; a
  descrição não altera a visibilidade ou a opacidade. As sublegendas das
  unidades de conservação ligam e desligam cada esfera apenas no mapa de
  referência; a base cartográfica permanece fixa. A camada fixa Inteligência territorial
  controla a visibilidade e a opacidade da análise selecionada nas abas, preservando
  essas escolhas ao trocar de análise. Os limites de navegação, recortes e estatísticas
  não são alterados. O catálogo apresenta cartões em três colunas, com tipo e
  estado da camada; cada cartão adiciona ou remove a camada, permanecendo
  temporariamente indisponível durante o carregamento. Os cartões ficam em seções
  expansíveis de bases cartográficas, vetoriais, imagens NRT,
  meteorologia e imagens de satélite. As bases Esri de imagem, ruas e sobreposição
  de vias e rótulos usam miniaturas estáticas distintas, com créditos no catálogo,
  no mapa e no PDF; a ordem das camadas determina a composição. O uso de mapas
  estáticos da Esri está sujeito aos termos e atribuições do fornecedor.
  O GOES-19 Canal 13 fica na seção de meteorologia junto ao vento;
  os outros produtos GOES-19 permanecem em imagens NRT. As miniaturas GOES-19
  são recortes ilustrativos estáticos de 10/12/2026
  às 18h20 UTC, obtidos do NASA GIBS / NOAA GOES-19. MODIS e VIIRS mostram
  mosaicos de 10/12/2026; os ventos usam o quadro GFS de 11/12/2026, 15h UTC.
  Sentinel-2 mantém sua miniatura ilustrativa. Nenhuma representa condições
  atuais. MODIS/Aqua e VIIRS/NOAA-20 e NOAA-21 usam mosaicos diários de
  refletância corrigida em cores naturais do NASA GIBS. Para o centro do mapa,
  procura-se a data global mais recente e até sete dias anteriores, verificando
  pixels de um bloco; a data selecionada aparece no cartão e no PDF. A busca é
  refeita ao mover o mapa, ao exibir a camada e a cada 30 minutos. Pixels escuros
  são uma estimativa de ausência de dados e podem excluir uma imagem válida;
  outras áreas podem ter lacunas ou nuvens. Se a busca falhar ou não encontrar
  imagem, o aviso aparece e a imagem deixa de ser exibida. A busca abre as seções correspondentes
  e, ao ser limpa, restaura os estados anteriores. O catálogo fecha pelo botão,
  por Escape ou ao clicar fora; adicionar ou remover uma camada mantém o catálogo aberto.
  No celular, o catálogo sobe até a borda inferior do mapa, sem encobri-lo,
  e acompanha as mudanças de tamanho do mapa. O título e o botão de fechar
  destacado permanecem visíveis durante a rolagem; o mesmo conteúdo é
  reutilizado nos dois layouts.
- O gerador interno `tools/miniaturas.html` não integra a publicação do Pages.
  Com um servidor local iniciado na raiz (por exemplo,
  `python -m http.server 48824 --bind 127.0.0.1`), abra
  `http://127.0.0.1:48824/tools/miniaturas.html`, escolha a camada, datas UTC e
  gere a prévia em canvas. O botão baixa um PNG; substitua manualmente o arquivo
  correspondente em `assets/img` e atualize datas e créditos no catálogo. A
  ferramenta não atualiza miniaturas automaticamente e não inclui Sentinel-2.
  Ela requer acesso às fontes e aos dados locais; vento exige previsão válida.
  Para bases Esri, mantenha as atribuições apresentadas e verifique a licença
  aplicável ao uso de mapas estáticos antes de publicar.
- Ventos a 10 m e em 850 hPa: previsões GFS/NOAA obtidas do repositório público
  NOAA na AWS, processadas na publicação do site e atualizadas aproximadamente
  a cada hora com cache compartilhado. O navegador consulta cada arquivo ao
  adicionar a camada e verifica atualizações a cada hora enquanto visível.
  Usa o ciclo mais recente com horizonte completo disponível. Cada nível apresenta
  nove quadros em intervalos de três horas, do horário de grade mais recente até
  24 horas depois; quando o cache é usado, resta menos tempo de previsão. A grade
  publicada de 0,25° é amostrada a 1° sobre a região,
  com interpolação visual entre pontos; cores indicam velocidade em m/s.
  Partículas indicam direção e velocidade relativa, não trajetórias reais ou
  transporte de fumaça. Com movimento reduzido, são exibidos traços estáticos.
  A navegação do mapa é limitada à América do Sul e entorno (60°S–20°N,
  95°O–25°O), cobertos pela grade de vento. O zoom mínimo é ajustado à dimensão
  do mapa para manter a área visível dentro dessa cobertura.
  O ciclo e a validade do quadro ficam visíveis. Uma previsão mais antiga que
  quatro horas pode ser exibida com aviso enquanto seu intervalo ainda cobre o
  horário atual; falhas da fonte também são informadas. Quando o intervalo
  termina, a imagem é ocultada até chegar uma previsão válida. O nível 850 hPa
  fica aproximadamente a 1,5 km acima do nível do mar, com altura variável.
  Um servidor local estático não executa a atualização automática dos arquivos:
  no Windows, atualize-os com `python scripts\etl_vento.py --output data\live\vento.json`;
  o script também gera `vento_850.json`.
- A camada Sentinel-2 de cor natural mostra a cena mais recente de cada
  quadrícula encontrada nos últimos 90 dias com até 20% de nuvens na cena,
  independentemente do player. O filtro usa o percentual da cena inteira, não
  garante céu limpo no centro e pode deixar lacunas; cenas sem percentual válido
  não são exibidas. Não é uma imagem simultânea de toda a área.
  A descrição informa a data e hora da imagem efetivamente desenhada no centro
  do mapa, no fuso selecionado, ou indica quando ela não pode ser identificada.
  Sua exibição usa leitura parcial dos COGs públicos do Earth Search e é limitada
  à escala 1:1.500.000 ou mais próxima, estimada com pixels CSS de 96 dpi.
  Fora desse limite, o mapa exibe um aviso. Resultados incompletos e falhas
  também são informados. A consulta é limitada a 20 páginas de 100 registros e
  80 quadrículas por visualização; a atualização ocorre ao mover o mapa e a cada
  30 minutos.
- As três imagens GOES-East do NASA GIBS compartilham a mesma linha do tempo:
  um único player aparece abaixo de “Adicionar camada” enquanto houver pelo menos
  uma camada temporal. As barras mostram um indicador de estado e não repetem o
  player, com repetição ligada inicialmente. O Canal 13 exibe sob a barra a
  legenda de temperatura de brilho em °C fornecida para o POLO, baseada na
  [escala NASA GIBS](https://gibs.earthdata.nasa.gov/legends/Clean_Longwave_Infrared_Window_Band_H.png),
  com aviso de que não representa a temperatura do ar. A legenda do Fire
  Temperature RGB segue a [orientação NOAA](https://www.star.nesdis.noaa.gov/GOES/documents/QuickGuide_Fire_Temperature_RGB.pdf):
  interpreta qualitativamente as cores de possíveis focos, sem temperaturas
  numéricas, e informa as limitações de nuvens e superfícies. No gerenciador, seus
  elementos ficam em uma linha com rolagem horizontal por toque ou teclado.
  O horário do quadro
  GOES aparece na caixa de identificação do mapa sempre que uma camada temporal
  está visível, inclusive pausada; usa o fuso selecionado no cabeçalho. Em telas
  estreitas, a caixa mostra apenas o horário, em uma linha rolável quando necessário.
  As explicações dos indicadores ficam na descrição de cada camada;
  o carregamento não acrescenta mensagens transitórias que mudem a altura do
  player, mas erros continuam visíveis. O intervalo em minutos é selecionado em múltiplos de 10; horas e dias
  aceitam valores de 1 a 60. A velocidade varia de 1x a 7x, limitada pelo tempo
  de carregamento dos quadros. As horas usam o fuso do cabeçalho e o timestamp da requisição é UTC.
  A janela inicial cobre três horas até o último quadro publicado antes da
  margem de 20 minutos; atrasos e lacunas reais podem ser maiores. A disponibilidade
  é atualizada automaticamente a cada cinco minutos. O botão de acompanhar os
  quadros mais recentes inicia ativo e em vermelho; nesse modo a janela avança
  com os novos quadros. Selecionar outro quadro, alterar o período ou iniciar a
  reprodução desativa o acompanhamento, preservando a janela escolhida. O botão
  pode religar ou desligar o acompanhamento. A atualização não interrompe a
  reprodução. O indicador verde indica imagem em
  sincronia com o player, não transmissão sem atraso.
  Durante a troca, o triângulo cinza indica que o próximo quadro está sendo carregado.
  Um triângulo laranja indica quadro ausente; vermelho indica ausência
  de imagem no período ou falha. Não se desenha quadro antigo nessas situações.
  O carregamento usa buffers sobrepostos e desativa apenas nos tiles GOES o
  fade individual do Leaflet, evitando piscadas na troca sem alterar outras camadas.
  Após iniciar a reprodução, os tiles
  carregados são mantidos apenas em memória, até 128 MiB aproximados e 512 tiles, sem
  pré-busca nem armazenamento persistente. Ao atingir o limite, os próximos
  tiles são carregados normalmente; o buffer é descartado ao mudar o mapa,
  período, intervalo ou conjunto de camadas, ou ao remover o player.
  As cópias usam canvas, pois o Leaflet descarta as imagens ao remover cada camada.
  Raster GOES fica abaixo dos limites e
  focos, independentemente da ordenação das barras. Novos produtos temporais
  devem integrar-se à linha do tempo compartilhada, não criar players independentes.
- Identificação no mapa: nome do território e descrição da análise; municípios
  individuais incluem a sigla do estado, sem alterar a navegação territorial.
  No celular, a descrição aparece abaixo da navegação territorial, sem cartão no mapa.
- O cabeçalho mostra o horário atual no computador e o seletor de fuso em
  ambos os layouts, iniciado no fuso do navegador. A seleção converte os
  horários e limites exibidos sem alterar
  filtros ou agregações: dias e meses UTC continuam sendo períodos UTC, e
  janelas da anomalia de focos continuam definidas em Manaus. O gráfico diário
  identifica os limites dos intervalos convertidos, incluindo o dia parcial.
- Análises: o botão de seleção identifica a análise; não repetir seu título no
  painel. Descrições metodológicas podem ser mantidas. No gerenciador de camadas,
  a legenda da inteligência territorial acompanha a análise selecionada e
  permite ocultar cada classe apenas no mapa, sem alterar contagens ou estatísticas.
  As escolhas são mantidas ao alternar entre análises.
- Anomalia térmica: um ponto GOES-19 por agrupamento, métricas e recortes
  territoriais baseados no ponto representativo. A janela de 72 horas termina
  no fim do intervalo de dez minutos da varredura NOAA GOES-19 ABI-L2-FDCF mais recente nos
  limites dos nove estados integrais, incluindo todo o Maranhão. São aceitas as classes
  10, 11, 30 e 31; elas não eliminam falsos alarmes. O horário é o início da
  varredura, não a hora exata de observação do pixel. Sua idade é exibida quando
  os dados estão atrasados. O total conta
  agrupamentos detectados, não focos, e inclui ativos e sem detecção na hora
  mais recente. Os ativos têm registro na mesma hora UTC da última varredura
  global; no mapa, as inativas perdem opacidade linearmente conforme a idade
  da última detecção do grupo, de 100% no fim da janela a 0%
  no limite de 72 horas. A ausência de detecção não comprova
  que o fogo esteja extinto. Dados são provisórios. No celular, os pontos ativos
  têm raio 25% maior para facilitar a seleção; os demais permanecem inalterados.
- O popup térmico mostra a localização, coordenadas copiáveis, horário no fuso
  selecionado, FRP do ponto representativo e coletas com detecção nas últimas
  12 janelas de dez minutos do agrupamento. Varreduras ausentes podem afetar a
  persistência. O botão de imagem adiciona ou liga Fire Temperature RGB e busca
  o último quadro disponível até a detecção, pausando o player compartilhado;
  informa o horário efetivamente selecionado ou o erro, e não presume que uma
  imagem anterior represente o mesmo instante. A imagem pode ter latência,
  lacunas e resolução distinta da detecção. O zoom preserva o popup; enquanto
  aberto, o cabeçalho sobre o mapa é ocultado para não cobrir seus controles.
- A introdução térmica e as informações sobre o GOES-19 ficam na caixa
  expansível “Entenda o dado”; a última detecção permanece visível fora dela.
- As legendas territoriais usam uma faixa horizontal flutuante compartilhada, com
  classes discretas separadas, degradê vertical decorativo e informações acessíveis
  no botão de detalhes. Somente o kernel usa rampa contínua. A legenda térmica
  mantém o aviso essencial e símbolos de opacidade variável. Quando necessário,
  a faixa rola por toque ou teclado.
- As legendas de idade dos focos e kernel seguem a mesma altura no computador.
  Ao entrar em idade dos focos, as faixas de 6h a 7d são ativadas, preservando
  as faixas mais antigas já selecionadas e permitindo ajustes posteriores.
- A análise experimental de distribuição de focos substitui a visualização de
  desvio por hexágono. Usa células de lado 25 km e mostra resultado, distâncias
  ajustada e bruta, posição histórica, anos utilizados e excluídos e limitações.
  Seu recorte compreende os nove estados integrais, incluindo todo o Maranhão.
  Seus indicadores permanecem disponíveis separadamente do mapa local.
  A legenda fica junto ao mapa e avisa que ausência de cor não indica ausência
  de fogo. A classificação é exploratória, não uma probabilidade ou decisão
  operacional, e depende da escala, da janela e dos sensores.
  Estados, municípios, UCs e TIs detalham o resultado regional sem recalcular
  D ou veredito. Os focos e a referência regional são atribuídos aos territórios
  pelos centros da grade de lado 2,5 km, não pelos pontos originais; a referência
  usa, em cada célula fina, a média das proporções regionais dos anos válidos,
  multiplicada pelo total regional atual. Os totais de áreas sobrepostas não
  devem ser somados, mas cada célula fina conta uma vez na seleção múltipla.
  Centros fora dos limites podem fazer a soma dos recortes diferir do total
  regional; o esperado não é a média histórica absoluta de focos.
  Células e manchas destacadas são regionais e podem cruzar os limites.
  Na visão territorial, o detalhe precede o ranking e ambos acompanham o recorte;
  o gráfico compara contagens do mesmo período em cada ano e calcula média móvel
  apenas com três anos consecutivos válidos. Anos excluídos são lacunas, não zero.
  Quando o período atual não cumpre os critérios de qualidade regional, sua
  contagem observada permanece visível, mas não entra na média móvel.
  Ao selecionar uma célula no mapa local, a visão territorial é substituída
  pelo histórico e veredito local da célula inteira. Um botão retorna ao
  detalhe territorial. Dados antigos sem séries por grupo exibem a
  indisponibilidade até a próxima geração, sem inventar históricos.
  A série diária mostra focos nas células destacadas da janela selecionada,
  aplicadas igualmente aos últimos 30 dias; mudar a janela pode alterar toda a
  série. Dias sem registros na região são identificados, não tratados como zero.
  Sem veredito regional, referência territorial e série destacada ficam ocultas.
- O mapa de anomalia local classifica cada célula de lado 25 km pela própria
  contagem no mesmo período de 2012 ao ano anterior. É atípica quando supera
  estritamente ao menos 90% dos anos válidos e excede a mediana em 3, 5, 7, 10
  ou 15 focos para janelas de 1, 3, 7, 15 ou 30 dias, respectivamente.
  Atípica que supera todos os anos válidos é recorde. Menos de oito anos válidos
  resulta em histórico insuficiente. Empates não contam; períodos cobertos
  sem focos contam zero. Em ano não bissexto, 29 de fevereiro vira 28; cada
  janela histórica conserva o número de dias a partir da data final.
  Os focos são atribuídos diretamente à grade local de 25 km; a base v3 é
  separada da grade fina usada pela distribuição regional.
  A interface usa apenas dias completos, na janela de 10h a 22h em Manaus.
  O dia completo só é usado após seu encerramento e cobertura declarada.
  Arquivos de fontes declaram intervalos, mas não garantem que o sensor operou
  sem lacunas. A série única usa NPP-375 até 2020 e NOAA-20 desde 2021;
  os sensores não são equivalentes e os totais não são somados.
  Áreas reúnem três ou mais células atípicas ou recordes conectadas por lado;
  são ordenadas pela soma do excesso sobre a mediana. Municípios são os
  intersectados pelas células, não uma medição de área queimada. Persistência
  conta as células da área também atípicas em cada janela maior disponível.
  O produto local inclui `areas`, inclusive como lista vazia quando não há
  áreas ou o período está indisponível. Arquivos anteriores sem esse campo
  são incompatíveis e devem ser regenerados, não interpretados como ausência
  de áreas.
  A atribuição territorial dos focos usa as coordenadas originais filtradas
  pelo mesmo sensor, horário e limite da contagem local, sem usar o centro ou
  a interseção do hexágono como substitutos. Na camada municipal, cada foco
  conta em no máximo um município: prioriza-se o interior e, havendo empate,
  o menor identificador em ordem lexicográfica. Pontos fora dos municípios
  permanecem sem atribuição, sem aproximação por distância; a quantidade por
  célula é informada em `focos_sem_municipio`. Outros recortes
  sobrepostos podem contar o mesmo foco; `amazonia_legal` o conta uma vez.
  Os identificadores de outros recortes usam `tipo:id`. Essa atribuição ainda
  não altera os indicadores regionais existentes.
  O pipeline também prepara, sem alterar a interface existente, arquivos
  `anomalia_celulas_{modo}_{dias}d.json` e
  `anomalia_territorios_{modo}_{dias}d.json`, com versão de esquema e estado
  explícito. Os históricos e limites são da célula inteira; a associação aos
  recortes usa os focos originais. Células analisadas intersectam a geometria
  do recorte; anomalias exigem ao menos um foco dentro dele. Grupos de três ou
  mais células vizinhas são regionais e contam no recorte quando uma célula do
  grupo contém foco nele. Municípios têm como pai o estado; UCs e TIs usam a
  Amazônia Legal, pois podem abranger mais de um estado. Recortes sobrepostos
  podem contar a mesma célula, mas o total regional não a duplica.
  O atualizador preserva temporariamente as fontes recentes; fontes recuperadas
  são verificadas pelo SHA-256 registrado na base e suas contagens por aquisição
  são comparadas com o SQLite. Divergências ou fontes ausentes geram estado
  indisponível, nunca contagens territoriais iguais a zero.
  `anomalia_serie_30d_{dias}d.json` contém 30 datas completas, com soma móvel
  da janela e limite recalculado para cada data usando sua própria cobertura
  histórica. Células sem focos no intervalo têm soma zero; limites sem oito
  anos válidos são `null`. A interface usa essa série completa, sem acrescentar
  pontos parciais.
  A distribuição espacial regional e seus indicadores continuam independentes
  e indicam seu período, que pode diferir do exibido pelo mapa local.
- O workflow diário gera `distribuicao_focos_{dias}d.json` separadamente e
  publica os produtos de células e territórios por modo e janela, além de
  `anomalia_serie_30d_{dias}d.json`. A análise compartilhada gera esses produtos
  diretamente; não é necessário gerar e publicar antes arquivos locais
  intermediários. Na primeira execução, a reconstrução da base temporal usa
  fontes anuais, mensais e diárias do INPE e pode demorar.
- Estatísticas territoriais térmicas usam os mesmos recortes e navegação dos
  focos, mas contam agrupamentos pelo ponto da última detecção. Barras separadas
  mostram ativos e inativos, na escala do maior total da lista. O ranking prioriza
  ativos, desempata por inativos e depois por nome. Sobreposições podem aparecer
  em mais de um território, mas contam uma vez no total selecionado.
- A evolução térmica reconstrói agrupamentos para cada hora UTC nas últimas
  72 horas e conta os ativos no recorte usando o ponto representativo histórico.
  Cartões de 12, 24, 48 e 72 horas mostram a variação entre as
  médias das duas metades, com “Novo” para base zero e final positivo. O gráfico
  mostra média móvel de quatro horas e tendência linear, que não é previsão;
  a hora mais recente é
  parcial. Horas sem registros válidos mostram zero observado, sem garantir
  cobertura ou ausência de fogo. O eixo usa o fuso selecionado.
- Ao selecionar um agrupamento, as estatísticas territoriais e a evolução
  agregada dão lugar à evolução da anomalia; fechar o popup ou usar o botão
  de retorno as restaura. No eixo, as datas ficam à esquerda do primeiro e à
  direita do último horário, na mesma altura, no fuso selecionado, inclusive
  ao redimensionar o gráfico.
  Essa evolução usa 12 intervalos UTC de 10 minutos
  até a última detecção do próprio grupo. Cada FRP médio é normalizado pelo
  maior FRP médio dos intervalos exibidos. A média móvel usa até quatro
  intervalos consecutivos com FRP válido, somente na sequência que termina
  na última coleta. Começa com os valores disponíveis e não é exibida se a
  sequência tiver menos de dois intervalos. Lacunas não são zero. A variação
  compara a primeira e a última média dessa sequência, sendo indisponível
  quando não há linha ou a primeira média é zero. A união de buffers ao longo de 72 horas
  pode conectar focos distantes por caminhos sucessivos.
- A atualização térmica é programada a cada 10 minutos em
  `.github/workflows/anomalia-termica.yml`. Ela reutiliza o artefato Pages da
  última execução bem-sucedida de `.github/workflows/adnax.yml` para
  o mesmo commit e substitui apenas o produto térmico. Após publicar uma nova
  versão do código, execute primeiro o workflow diário; sem seu artefato
  disponível, a atualização térmica falha explicitamente. Agendamentos do
  GitHub podem sofrer atrasos. As varreduras processadas são mantidas em cache
  incremental do Actions por até 144 horas; falhas ou varreduras ausentes são
  informadas e períodos históricos incompletos não são apresentados como zero.
  A aba consulta o produto a cada 10 minutos enquanto
  estiver selecionada.
- Seletor de período: fundo elevado, seleção vermelha, `aria-pressed` e foco
  visível; o estado selecionado não depende apenas da cor.
- Métricas: cartões em superfície, valores em tipografia de destaque e
  identificador em fonte monoespaçada.
- Estatísticas territoriais: cartões centralizados e clicáveis selecionam NOAA-20,
  NOAA-21 ou ambos no cartão de total em largura dupla, com seleção vermelha e
  `aria-pressed`. O total respeita o filtro; o sensor não selecionado é indicado
  como indisponível, não como zero.
- Painel de focos: satélites, período, ranking territorial, evolução e distribuição
  mensal nessa ordem. O cabeçalho com a marca e navegação territorial permanece fixo.
- Cada minicard conta uma faixa exclusiva de idade, com limite inferior inclusivo
  e superior exclusivo. Os cartões são independentes e podem ser combinados ou
  desativados; inicialmente estão selecionadas as faixas até menos de 3 dias.
  Seus números respeitam os filtros de satélite e território, não a seleção de faixas.
- O painel de legendas fica oculto enquanto o gerenciador está aberto, no computador
  e no celular. Fechado o gerenciador, apresenta a legenda territorial e ganha abas
  para as camadas adicionadas; as abas permitem navegação por toque e teclado.
  As legendas territoriais usam uma faixa compacta com título à esquerda, classes
  e botão de informações à direita, com rolagem horizontal quando necessário. A escala do
  Canal 13 aparece centralizada abaixo do título; seu aviso fica na linha do
  título e pode ser rolado quando necessário. A imagem pode ser aberta ampliada.
  Remover uma camada remove sua aba; camadas ocultas são identificadas por texto.
  Imagens sem escala temática exibem sua descrição, sem inventar classes.
  A legenda de idade aparece somente no modo de focos, flutuando na base do mapa
  no computador e no celular. Cada faixa pode ser ligada ou desligada
  na legenda do mapa, em sincronia com o gerenciador de camadas; o filtro altera
  apenas os pontos no mapa, não as contagens ou estatísticas. No celular, ocupa uma linha com rolagem
  horizontal por toque ou teclado. Ao rolar, o mapa e a legenda encolhem até 45%
  da tela e permanecem fixos abaixo do cabeçalho; o painel continua rolando.
- Explicações complementares da aba de focos ficam em seções nativas `+info`,
  que exibem `-info` quando abertas, na cor da marca; avisos de erro, estados de carregamento e distinções essenciais
  dos dados permanecem visíveis.
- Listas territoriais: ranking com posição, valor, percentual do total único da
  seleção e barra proporcional ao maior valor da lista; áreas sobrepostas podem
  somar mais de 100%. As linhas oferecem retorno ao nível territorial anterior:
  do município ao estado e do estado ou de outros recortes à Amazônia Legal.
  Setas aparecem ao passar o mouse, ao focar ou em telas de toque. Sem focos,
  percentuais ficam indisponíveis e barras vazias.
- Evolução dos focos: cinco abas compactas mostram janela e variação com
  símbolo, texto e cor semântica; a selecionada usa vermelho e `aria-selected`.
  Barras corais em degradê e linha âmbar identificam as séries por forma e
  legenda; a linha tracejada de 3 dias identifica a referência de 24h. Há
  tooltip, navegação por teclado e tabela acessível.
- Distribuição mensal: barras pareadas na mesma escala, valores e variações
  frente ao mês anterior e à média; cores interpoladas vão do verde ao vermelho,
  incluindo dezembro do ano anterior na comparação de janeiro quando disponível,
  com neutralidade de −15% a +15%. Comparações ao mês anterior são contornadas;
  as da média têm fundo preenchido e o mês parcial usa bordas tracejadas.
  O mês parcial usa listras e os meses futuros são indisponíveis. O asterisco
  identifica médias sem todos os anos desde 2012. A série mensal do ano atual
  usa apenas NOAA-20, entre 10h e 22h de Manaus, independentemente do filtro
  operacional; detalhes metodológicos têm acesso por mouse, toque e teclado.
  Cada mês abre um gráfico com a média histórica em todos os dias do mês e
  focos do ano corrente somente até a atualização. O dia da última atualização
  só aparece após o primeiro foco NOAA-20 na Amazônia Legal; um zero no recorte
  continua válido quando há registro em outro território. O trecho final
  tracejado indica dados parciais, não confirmação de passagem ou cobertura.
  Ambas as séries respeitam o recorte territorial; lacunas não são zeros e os
  valores diários e anos de referência estão disponíveis em tabela.
  A evolução de focos e suas médias móveis também usam somente NOAA-20,
  independentemente do filtro operacional, com identificação visível.
- Mapa: controles Leaflet, avisos e atribuição compatíveis com o tema, sem
  filtros nas imagens ou nos dados. A legenda preserva a paleta cartográfica.
- Telas estreitas: mapa e painel empilhados; transições desativadas quando a
  pessoa prefere movimento reduzido.

Ao criar novos componentes, usar os tokens, testar contraste de pelo menos
4,5:1 para texto normal e 3:1 para texto grande e componentes gráficos
essenciais, manter nomes acessíveis e testar teclado. Não criar estados
operacionais, gráficos ou classificações fictícios para preencher a interface.

## Limitações de acessibilidade

A seleção de um hexágono ainda exige clique no mapa; não há alternativa
equivalente por teclado ou leitor de tela. Os controles nativos do Leaflet
mantêm seus nomes originais em inglês. Uma avaliação WCAG completa e essas
melhorias permanecem pendentes.
