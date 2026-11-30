# SPHEREx Motion Explorer (Planeta-X)

**Site publicado:** https://monica1602.github.io/Planeta-X/

Observatório virtual + máquina do tempo astronômica + detector de movimento, criado para o desafio
[Planeta X e SPHEREx — NASA Space Apps 2026](https://www.spaceappschallenge.org/2026/challenges/planet-x-and-spherex/?tab=resources).

A aplicação usa **imagens reais** da missão SPHEREx (Data Release 1, NASA/IPAC IRSA) para explorar uma região do céu,
comparar observações feitas em datas diferentes e apontar fontes que parecem ter se deslocado ou mudado de brilho.

> “Planeta X” é o nome do desafio, não uma afirmação científica. A ferramenta aponta **candidatos**;
> nenhum resultado deve ser tratado como descoberta sem validação independente (outros levantamentos, novas épocas, análise especializada).

---

## Sumário

1. [Como usar (as 5 etapas)](#como-usar-as-5-etapas)
2. [Alvos incluídos](#alvos-incluídos)
3. [Metodologia científica](#metodologia-científica)
4. [Executar localmente](#executar-localmente)
5. [Gerar ou atualizar dados (pipeline)](#gerar-ou-atualizar-dados-pipeline)
6. [Formato dos dados](#formato-dos-dados)
7. [Arquitetura do código](#arquitetura-do-código)
8. [Testes](#testes)
9. [Publicação](#publicação)
10. [Limitações conhecidas](#limitações-conhecidas)
11. [Fontes de dados e créditos](#fontes-de-dados-e-créditos)

---

## Como usar (as 5 etapas)

### 1. Seleção de coordenadas
- Digite **AR/Dec** em graus decimais (`133.7951 -7.2451`) ou sexagesimal (`08h55m10.8s −07°14′42″`).
- Ou busque por **nome** (ex.: `Barnard's star`), resolvido pelo serviço Sesame do CDS.
- Ajuste o **campo de visão** e navegue no mapa interativo (Aladin Lite) com o mosaico colorido da SPHEREx
  ou camadas de comparação (bandas SPHEREx individuais, 2MASS, AllWISE, DSS2).
- Clicar no mapa preenche AR/Dec. O retângulo mostra a área do recorte (~5,2′).
- Os cinco alvos do desafio já têm dados preparados. Para outras coordenadas, a página mostra o link da consulta SIA da IRSA e o comando do pipeline que gera o recorte (a IRSA não aceita consultas diretas do navegador por CORS).

### 2. Consulta às observações
- Escolha o **detector/banda** (D1–D6, de 0,75 a 5 µm).
- A tabela lista cada observação: identificador, data (UTC), comprimento de onda no alvo, largura de banda,
  PSF, fração de pixels ruins e link para o **FITS original** na IRSA.
- As observações são agrupadas automaticamente em **épocas** (visitas separadas por mais de 30 dias).

### 3. Comparação temporal
- **Lado a lado:** época A, época B e diferença B − A, com a mesma escala de contraste em A e B.
- **Animação (pisca-pisca):** alterna entre épocas ou percorre os quadros individuais; velocidade ajustável.
- **Subtração:** vermelho = mais brilho em B, azul = mais brilho em A. Um par azul/vermelho lado a lado indica deslocamento.
- Controles: stretch (asinh, log, linear, raiz), mapa de cor, normalização fotométrica e
  **“Comparar só λ equivalentes”** (usa apenas quadros cujo comprimento de onda difere ≤ 1% entre épocas).
- Sobreposições: posição prevista do alvo, catálogo Gaia/CatWISE, detecções e marcações.

### 4. Detecção de candidatos
- **Detectar movimento** encontra fontes nas duas épocas, associa-as, corrige o desalinhamento residual e lista
  candidatos acima de um deslocamento mínimo (px) e de uma significância mínima (σ), ambos ajustáveis.
- Cada candidato recebe um **índice de confiabilidade 0–100** com os motivos (ver metodologia) e é comparado
  com o movimento próprio do Gaia DR3/CatWISE2020 (consistente, marginal ou inconsistente).
- O alvo selecionado tem uma medição própria: deslocamento medido × previsto pelo catálogo, com incerteza.
- **Fotometria:** curva de luz por quadro e distribuição espectral (SED) por época; teste de variabilidade só entre λ equivalentes.
- Se a comparação mudar (época, banda, λ, normalização), os resultados anteriores são descartados e a detecção deve ser refeita.

### 5. Resultados e compartilhamento
- **Marcações:** com o modo de marcação ativo, clique na imagem para marcar uma posição com tipo (objeto em movimento, mudança de brilho, fonte nova/transitória, provável artefato, outro) e nota. Ficam salvas no navegador e podem ser exportadas/importadas em JSON.
- **Exportações:** relatório HTML (imagens, parâmetros, candidatos, avisos), CSV de candidatos, JSON, GIF, WebM e PNG.
- **Link compartilhável:** codifica alvo, banda, épocas, modo e marcações na URL (`#s=…`).

O botão **“Começar com a Estrela de Barnard”** carrega o alvo na banda D1, mostra a comparação lado a lado e já executa a detecção.

---

## Alvos incluídos

| Alvo | Tipo | O que observar | Bandas sugeridas |
|---|---|---|---|
| Estrela de Barnard | Anã vermelha M4V | Maior movimento próprio conhecido (~10,4″/ano, ~1 px a cada 7 meses) | D1–D3 |
| Epsilon Indi B | Par de anãs marrons T1 + T6 | Movimento rápido; Ba e Bb (~0,7″) não são resolvidas | D4–D6 |
| WISE 0855−0714 | Anã marrom Y (~250 K) | Movimento ~8,1″/ano; praticamente invisível abaixo de 4 µm | D6 |
| RW Aurigae | Binária T Tauri jovem | Variações de brilho; A e B (~1,4″) não resolvidas | Todas, só λ equivalentes |
| R Draconis | Variável Mira (~246 dias) | Variabilidade; campo perto do polo norte da eclíptica | D1–D3 (atenção à saturação) |

Cada alvo tem entre 223 e 283 recortes reais distribuídos em seis detectores.

---

## Metodologia científica

**Pré-processamento (pipeline Python).** Cada imagem nível 2 é reprojetada para uma grade comum TAN de 51×51 px
(6,15″/px, a escala nativa; norte para cima) centrada na posição do alvo propagada para 2026,0. Bandeiras de qualidade
viram máscara: pixels graves (transientes, overflow, não funcionais, quentes/frios, não linearidade, ausentes) são descartados;
artefatos (persistência, crosstalk, fantasmas, rastros, bloom, snowball, halo) são marcados.

**Empilhamento por época.** Os quadros de cada época são combinados pela mediana, reduzindo ruído e artefatos isolados.
Pixels sem dado são preenchidos por interpolação apenas para a subtração.

**Comparação espectral.** A SPHEREx usa filtros lineares variáveis: cada quadro mede um λ diferente no alvo.
Comparar λ distintos imita variação de brilho; por isso a comparação padrão exige λ equivalentes (≤ 1%).
Sem nenhum par equivalente, a interface avisa e bloqueia a detecção.

**Detecção e associação.** Fundo e ruído robustos (mediana/MAD), máximos locais acima de Nσ, centroides por momentos.
Núcleos saturados (pixels contíguos sem dado) viram uma única fonte com erro sistemático extra. As fontes são associadas
entre épocas (raio 2,5 px) e o desalinhamento residual é estimado pela mediana dos deslocamentos das estrelas de referência.

**Candidatos e confiabilidade.** Um candidato tem deslocamento corrigido ≥ limiar e significância ≥ limiar.
O índice de confiabilidade (0–100) soma pontos por significância, SNR e consistência entre bandas, e penaliza
saturação, borda, pixels de artefato, SNR baixo e **possíveis fantasmas** (fontes que se movem exatamente como uma estrela
brilhante vizinha). É uma heurística para priorizar inspeção, **não uma probabilidade**.

**Comparação com catálogos.** O deslocamento medido é convertido em movimento próprio (mas/ano) e comparado com
Gaia DR3 ou CatWISE2020: consistente (≤ 3σ), marginal (≤ 5σ) ou inconsistente. A incerteza inclui um piso de 0,1 px
e 0,3 px extra para núcleos saturados. A medição do alvo só é aceita se uma fonte associada nas duas épocas estiver
mais próxima da posição prevista do que de qualquer outra estrela do catálogo.

**Fotometria.** Abertura circular com anel de fundo; MJy/sr → µJy e magnitude AB auxiliar.

---

## Executar localmente

O site é estático (HTML + ES modules, sem build nem dependências de frontend):

```bash
git clone https://github.com/monica1602/Planeta-X.git
cd Planeta-X
python3 -m http.server 8000   # abra http://localhost:8000
```

É preciso servir por HTTP (abrir `index.html` direto do disco bloqueia os módulos e o carregamento dos dados).
O mapa e a busca por nome dependem dos serviços do CDS; se estiverem fora do ar, o restante funciona com os dados locais.

---

## Gerar ou atualizar dados (pipeline)

Requer Python ≥ 3.10 e acesso à internet (IRSA e bucket público na AWS, sem credenciais):

```bash
pip install -r pipeline/requirements.txt

python pipeline/build_targets.py                       # todos os alvos (~15 min)
python pipeline/build_targets.py barnard r-dra         # alvos específicos
python pipeline/build_targets.py --custom meu-alvo 269.45 4.74 "Meu alvo"   # nova região (AR, Dec em graus)
```

Etapas: consulta SIA (coleção `spherex_dr1`) → leitura dos FITS em `s3://nasa-irsa-spherex/` →
reprojeção para a grade comum → máscara de qualidade → catálogo do campo (Gaia DR3/CatWISE2020 via IRSA TAP) →
escrita em `data/<id>/` e atualização de `data/targets.json`. Alvos já existentes são mantidos se a IRSA falhar.

---

## Formato dos dados

```
data/
├── targets.json          # índice dos alvos (id, nome, AR/Dec, nº de quadros, bandas)
└── <id>/
    ├── meta.json         # referência, grade, catálogo do campo e metadados de cada quadro por banda
    ├── D1.f32 … D6.f32   # Float32 little-endian, quadros 51×51 concatenados, MJy/sr (NaN = sem dado)
    └── D1.mask … D6.mask # Uint8 por pixel: 1 = sem dado/grave, 2 = artefato
```

Cada quadro em `meta.json` tem `obs_id`, `mjd`, `date`, `wavelength` (µm, no alvo), `bandwidth`, `exptime`,
`psf_fwhm`, fração de pixels ruins e `url` do FITS. Quadros sem comprimento de onda válido são descartados pela interface.

---

## Arquitetura do código

| Arquivo | Responsabilidade |
|---|---|
| `index.html`, `css/style.css` | Página única com as 5 etapas; tema escuro, responsivo, acessível |
| `js/app.js` | Estado da aplicação e integração de todas as etapas |
| `js/sky.js` | Mapa Aladin Lite, camadas HiPS, marcadores e campo de visão |
| `js/coords.js` | Parsing/formatação de coordenadas, datas, projeção TAN, propagação de movimento próprio |
| `js/data.js` | Carregamento de índices/cubos, agrupamento em épocas, pareamento de λ |
| `js/imaging.js` | Estatística, empilhamento, máscaras, inpaint, diferença, stretch e mapas de cor |
| `js/detect.js` | Detecção, associação, registro, candidatos, confiabilidade, catálogo, fantasmas |
| `js/photometry.js` | Fotometria de abertura, recentragem, variabilidade, magnitude AB |
| `js/plot.js` | Gráficos SVG (curva de luz, SED) |
| `js/gif.js` | Codificador GIF89a próprio |
| `js/report.js` | Relatório HTML, CSV, estado compartilhável, downloads |
| `pipeline/build_targets.py` | Geração dos dados reais a partir da IRSA |
| `tests/core.test.mjs` | Testes automatizados |

---

## Testes

```bash
npm test        # Node ≥ 18, sem dependências
```

Cobrem parsing de coordenadas, projeção e propagação, detecção de uma estrela sintética em movimento,
empilhamento/subtração/épocas, fotometria e variabilidade, codificador GIF, estado compartilhável e um teste
com os **dados reais da Estrela de Barnard** (o deslocamento medido deve concordar com o Gaia).

---

## Publicação

O site é publicado pelo **GitHub Pages** a partir da raiz da branch `main`: cada merge atualiza
https://monica1602.github.io/Planeta-X/ em poucos minutos.

---

## Limitações conhecidas

- O DR1 tem poucas épocas por região (geralmente duas a quatro, separadas por ~6 meses); a **paralaxe** se mistura ao movimento próprio.
- Deslocamentos menores que ~0,3 px (≈ 2″) são difíceis de medir com pixels de 6,15″.
- Estrelas brilhantes **saturam** (núcleo sem dado), aumentando a incerteza do centroide.
- Fontes muito fracas em uma banda (ex.: WISE 0855 abaixo de 4 µm) não são recuperadas; a interface informa “não detectado”.
- Fantasmas ópticos, halos, fontes misturadas e diferenças de λ podem imitar movimento ou variabilidade.
- O índice de confiabilidade é heurístico e não substitui validação independente.

---

## Fontes de dados e créditos

- **SPHEREx DR1** — NASA/JPL-Caltech/IPAC, via [IRSA](https://irsa.ipac.caltech.edu/Missions/spherex.html) (SIA, TAP e bucket `s3://nasa-irsa-spherex/`).
- **Gaia DR3** — ESA/Gaia/DPAC; **CatWISE2020** — Marocco et al. 2021; ambos via IRSA TAP.
- **Aladin Lite**, **HiPS** e **Sesame** — CDS, Université de Strasbourg/CNRS.
- Desafio: [NASA Space Apps Challenge 2026 — Planet X and SPHEREx](https://www.spaceappschallenge.org/2026/challenges/planet-x-and-spherex/).
