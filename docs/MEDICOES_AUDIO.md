# Medições de Paridade de Áudio (`Frente A`)

> **SO:** `Windows-11-10.0.26300-SP0` · **Python:** `3.12.10`
> **Canal principal:** `chrome` (`158.0.8127.108`)
> **FFmpeg:** `C:\yt-dlp\ffmpeg.EXE`

> **Como ler.** As medições comparam a cadeia de áudio rodando **na página do navegador**
> (MA7 mede a velocidade desse render) com a reserva em FFmpeg. Na exportação padrão
> (`render.audio_cadeia = auto`) o gate e o compressor ainda saem pelo **FFmpeg**
> (`AUDIO_NAVEGADOR_PARIDADE_MEDIDA = False` em `src/export/video_render/fidelidade.py`);
> a diferença que isso causa é a tabela MA12. A página só é usada com `render.audio_cadeia = navegador`.

## Canais testados

| Canal | Disponível | Versão | SHA-256 (cadeia completa) |
|---|---|---|---|
| `msedge` | Não | — | Nenhum navegador disponível para iniciar (msedge: BrowserType.launch: Target page, context or browser has been closed |
| `chrome` | Sim | `158.0.8127.108` | `bbcf466c1faa002f...` |
| `headless_shell` | Sim | `153.0.8010.12` | `bbcf466c1faa002f...` |

## Resumo MA1–MA9

| ID | Medição | Resultado | Alvo | Status |
|---|---|---|---|---|
| MA1 | Janelas × inteiro (40 s / 4 janelas) | 0 amostras dif. | 0 amostras dif. | OK |
| MA2 | Determinismo (2 execuções) | SHA iguais=True | SHA-256 idêntico | OK |
| MA3 | Ao vivo × offline | 0 dif. >250 ms; pico antes=-200.0 dBFS | 0 dif. >250 ms; pico ≤ −35 dBFS | OK |
| MA5 | EQ FFmpeg corrigido × página | -80.406 dB re. sinal | ≤ −70 dB re. sinal | OK |
| MA6 | Latência do compressor compensada | pico comp=0 / sem=288 | 0 / 288 | OK |
| MA7 | Velocidade (60.0 s) | 79.5× (0.755 s) | ≥ 50× | OK |
| MA9 | Transporte HTTP (`32 MiB`) | GET 246.2 MB/s · PUT 215.9 MB/s | ≥ 100 MB/s | OK |

## MA4 — Comparação entre canais

| Par | SHA-256 iguais | RMS da diferença (dBFS) | Status |
|---|---|---|---|
| `chrome vs headless_shell` | True | -200.0 | OK |

## MA12 — Reserva FFmpeg contra página (registro)

| Cenário | Página (dBFS) | FFmpeg `acompressor` (dBFS) | FFmpeg − Página (dB) |
|---|---|---|---|
| −18 dB, 4:1 | -22.32 | -25.757 | -3.44 |
| −24 dB, 3:1 | -21.741 | -28.462 | -6.72 |
| −18 dB, 2:1 | -22.769 | -24.939 | -2.17 |
| −30 dB, 4:1 | -20.193 | -33.358 | -13.16 |
