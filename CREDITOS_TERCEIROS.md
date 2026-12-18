# Créditos e Licenças de Terceiros

O CapIAu-Talho não redistribui pesos de modelos neurais (todos os downloads opcionais partem diretamente do Hugging Face ou dos repositórios oficiais sob pedido explícito do usuário), mas preserva integralmente os avisos de autoria, licença e modificação abaixo.

| Componente / Modelo | Autor / Origem | Licença | Uso no CapIAu-Talho & Notas |
|---|---|---|---|
| **NVIDIA Parakeet TDT 0.6B v3** | NVIDIA (`nvidia/parakeet-tdt-0.6b-v3`), exportação ONNX int8 por `csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8` | **CC-BY-4.0** | Motor opcional de transcrição local em CPU (`nvidia_parakeet`). A quantização `int8` e conversão ONNX constituem modificação do modelo original. |
| **sherpa-onnx** | Next-gen Kaldi (`k2-fsa/sherpa-onnx`) | **Apache-2.0** | Runtime ONNX local utilizado no denoise (`DPDFNet 48 kHz`) e no worker de transcrição `sherpa_worker.py`. |
| **HeyGen HyperFrames (`parakeet.ts` / `sherpaWorker.ts`)** | Copyright 2026 HeyGen, Inc. | **Apache-2.0** | Algoritmos de junção de tokens (`tokens_para_palavras`), segmentação no silêncio (`janelas_por_silencio`) e remendo de lacunas (`trechos_perdidos` / `emendar_trecho`) adaptados em `src/transcription/sherpa_palavras.py`. |
| **Wav2Vec2 XLSR Open Brazilian Portuguese v2** | `lgris/wav2vec2-large-xlsr-open-brazilian-portuguese-v2` | **Apache-2.0** | Modelo opcional sob demanda (`wav2vec2_ctc_ptbr`) para alinhamento forçado neural via CTC em português brasileiro. |
