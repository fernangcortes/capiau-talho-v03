# Método: achar o mesmo momento em duas câmeras pelo som

> Medido em 26/12/2026 no projeto *Making of Monstro* (530 vídeos, 12,9 h, três câmeras). Nada disto está no programa: é a base do bloco **`5L`** do [Grande Plano](./GRANDE_PLANO_UNIFICADO_2026-11.md). Tudo roda no computador, sem IA paga e sem baixar modelo, com `ffmpeg`, NumPy e SciPy.

## Resultado

| Etapa | Pares de câmeras diferentes |
|---|---|
| Nota 19 ou mais | 9, todos verdadeiros |
| Entre 6 e 18, depois da conferência | 5 verdadeiros (4 confirmados e 1 provável) |
| **Total encontrado** | **14** |

- Dos 9 primeiros, 7 têm as mesmas palavras transcritas no mesmo segundo (o melhor, 149 de 223) e 2 só se confirmam pelo volume.
- **O corte de nota 19 é seguro, mas perde pares.** Os de nota 12, 10, 9, 8 e 6 também são verdadeiros: as falas batem, a imagem mostra a mesma situação, ou o vídeo se encaixa em sequência com os vizinhos. O provável é o de nota 6, porque a cópia leve dele só tem 10 s de som.
- Não se sabe quantos pares reais ficaram de fora. Não existe gabarito completo.

## Como funciona

1. **Extrair o som** da cópia leve (proxy): mono, 8.000 Hz.
2. **Fazer o espectrograma:** janela de 1.024 amostras, passo de 256 (32 ms), em logaritmo. Subtrair a mediana de cada frequência, para tirar o ruído fixo de cada câmera.
3. **Marcar os picos:** pontos que são o máximo numa vizinhança de 25 frequências por 15 instantes e passam de 1,5 acima da mediana.
4. **Formar os códigos:** ligar cada pico aos 6 seguintes, se estiverem a menos de 64 passos (cerca de 2 s). O código é (frequência 1, frequência 2, distância no tempo).
5. **Votar:** para cada código que aparece em 2 a 40 pontos do acervo, cada par de vídeos ganha um voto no deslocamento entre eles, em faixas de cerca de 0,1 s. A **nota** é o maior número de votos num mesmo deslocamento, que já é o ponto de sincronia.
6. **Conferir:** comparar a curva de volume dos dois (100 medidas por segundo, em logaritmo) no trecho comum, com ajuste de até 0,5 s.

```python
SR, HOP = 8000, 256
_, _, Z = scipy.signal.stft(som, SR, nperseg=1024, noverlap=1024 - HOP, padded=False)
M = np.log(np.abs(Z) + 1e-7)
M -= np.median(M, axis=1, keepdims=True)
picos = (M == scipy.ndimage.maximum_filter(M, (25, 15))) & (M > 1.5)
f, t = np.nonzero(picos)
ordem = np.argsort(t); f, t = f[ordem], t[ordem]
for k in range(1, 7):
    dt = t[k:] - t[:-k]
    ok = (dt > 0) & (dt < 64)
    codigos = (f[:-k][ok] << 16) | (f[k:][ok] << 6) | dt[ok]   # instante: t[:-k][ok]
```

## Regra sugerida para começar

1. Comparar só vídeos de **câmeras diferentes**. Entre vídeos da mesma câmera apareceram notas falsas de até 17, talvez por música ou ruído repetido, e volume parecido em trechos curtos (até 0,60).
2. Aceitar candidatos a partir da nota 6.
3. Confirmar pelo **volume alinhado**. Nos 40 candidatos de maior nota, os verdadeiros ficaram em 0,44 ou mais e os falsos em 0,22 ou menos.
4. Somar, quando houver transcrição, as palavras iguais no mesmo segundo; e o encaixe sem sobreposição com os vídeos vizinhos da mesma câmera.
5. Mostrar como **sugestão**. A pessoa confirma.

Esses limites foram escolhidos nos mesmos vídeos em que foram medidos. **Precisam ser conferidos em outro projeto antes de virar padrão.**

## Tempo num notebook de 4 núcleos, sem placa de vídeo

| Etapa | Tempo |
|---|---|
| Extrair o som e marcar os picos (12,9 h de material, 3 em paralelo) | 113 s |
| Comparar todos com todos | 4 s |

## O que não serviu para isto

Usando os 9 primeiros pares como gabarito, em que posição cada pista põe o vídeo certo entre 271:

| Pista | Acertou de primeira | Pior posição |
|---|---|---|
| Falas transcritas, pelo MiniLM (8 melhores) | 6 de 9 | 131 |
| CLIP, quadro mais parecido | 2 de 9 | 105 |
| Descrições já prontas, pelo MiniLM | 2 de 9 | 166 |

O filtro `signature` do `ffmpeg` só acha cópias do mesmo vídeo, e levou 45 s num par. As falas ajudam a confirmar, mas falham quando há pouca fala.

## Cuidados

- A cópia leve precisa ter o som inteiro. Neste projeto, 8 dos 530 vídeos têm o som mais curto que o original: `MVI_4220`, `MVI_4327`, `MVI_4341` e os `.MTS` `00141`, `00143`, `00145`, `00146` e `00159`. Refazer essas cópias antes de medir de novo.
- O método deve valer para gravador de som separado, mas isso não foi testado: o projeto não tem áudio solto.

## Gravação partida pela câmera (outra pista, mais simples)

Comparar o último quadro de um arquivo com o primeiro do seguinte, em 160×90 e tons de cinza, só entre números vizinhos. Em 158 pares, 5 emendas deram correlação de 0,999 ou mais e o melhor par errado ficou em 0,616. Levou 60 s. Dois pares não puderam ser conferidos porque a cópia do `00159` está quebrada; pela duração de 680,7 s, `00159` e `00160` parecem uma sexta emenda.
