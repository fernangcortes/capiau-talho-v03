"""G0 (Frente G / Estagio 4A): medicoes de cor no navegador e no ffmpeg desta maquina.

Responde, com numero e nao com palpite:
  1. o ffmpeg tem os filtros de que a cor tecnica depende (zscale, tonemap, lut3d...)?
  2. o navegador (Edge / Chromium do app) obedece a etiqueta de cor do H.264 e,
     sem etiqueta, decodifica um HD com qual matriz (601 ou 709)?
  3. quanto custa gerar um proxy 720p (tempo do proxy / duracao da fonte)?

Uso:
    python scripts/medir_cor.py                 # ffmpeg + amostras + tempo de proxy
    python scripts/medir_cor.py --servir        # idem e abre a pagina de medicao
    python scripts/medir_cor.py --fonte F:/x.MTS  # tempo de proxy com um bruto real

Saidas em data/medicoes_cor/ (fora do git): medir_cor.json (ffmpeg e proxy) e
resultado_navegador.json (gravado pela propria pagina via POST no servidor local).
"""
from __future__ import annotations

import argparse
import http.server
import json
import platform
import shutil
import subprocess
import sys
import time
import webbrowser
from datetime import datetime, timezone
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[1]
SAIDA = RAIZ / "data" / "medicoes_cor"
PORTA = 8765

FILTROS_INTERESSE = ("zscale", "tonemap", "tonemapx", "libplacebo", "lut1d", "lut3d",
                     "haldclut", "curves", "colorspace", "signalstats", "colormatrix")
BSFS_INTERESSE = ("h264_metadata", "hevc_metadata")

# Tres amostras do MESMO RGB (barras SMPTE HD). A etiqueta sempre descreve os
# dados, exceto em "semtag", que e o caso real das 259 MTS: dados 709, sem tag.
# As etiquetas vao no QUADRO (setparams): no ffmpeg 8.x as flags do encoder
# perdem para as propriedades do quadro, e o proprio scale ja carimbaria bt709.
AMOSTRAS = {
    "semtag": {"matriz": "bt709",
               "setparams": "colorspace=unknown:color_primaries=unknown:color_trc=unknown:range=unknown"},
    "bt709": {"matriz": "bt709",
              "setparams": "colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv"},
    "bt601": {"matriz": "bt601",
              "setparams": "colorspace=smpte170m:color_primaries=smpte170m:color_trc=smpte170m:range=tv"},
}


def _rodar(cmd: list[str], timeout: float = 600) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8",
                          errors="replace", timeout=timeout)


def medir_ffmpeg() -> dict:
    ff = shutil.which("ffmpeg")
    if not ff:
        return {"ffmpeg": None, "erro": "ffmpeg nao esta no PATH"}
    versao = _rodar(["ffmpeg", "-hide_banner", "-version"]).stdout.splitlines()[0]
    filtros_txt = _rodar(["ffmpeg", "-hide_banner", "-filters"]).stdout
    nomes = {ln.split()[1] for ln in filtros_txt.splitlines()
             if len(ln.split()) >= 3 and "->" in ln.split()[2]}
    build = _rodar(["ffmpeg", "-hide_banner", "-buildconf"]).stdout
    bsfs = set(_rodar(["ffmpeg", "-hide_banner", "-bsfs"]).stdout.split())
    return {
        "ffmpeg": ff,
        "versao": versao,
        "filtros": {f: (f in nomes) for f in FILTROS_INTERESSE},
        "bsfs": {b: (b in bsfs) for b in BSFS_INTERESSE},
        "buildconf": {k: (f"--enable-{k}" in build) for k in ("libzimg", "libplacebo", "vulkan")},
    }


def gerar_amostras() -> dict:
    """Barras SMPTE HD 1280x720: PNG de referencia + 3 MP4 (10 quadros, yuv420p tv)."""
    SAIDA.mkdir(parents=True, exist_ok=True)
    ref = SAIDA / "ref_smpte.png"
    _rodar(["ffmpeg", "-hide_banner", "-y", "-f", "lavfi", "-i", "smptehdbars=s=1280x720:d=1",
            "-frames:v", "1", "-pix_fmt", "rgb24", str(ref)]).check_returncode()
    saida = {"referencia": ref.name}
    for nome, sp in AMOSTRAS.items():
        destino = SAIDA / f"smpte_{nome}.mp4"
        vf = (f"scale=out_color_matrix={sp['matriz']}:out_range=tv,format=yuv420p,"
              f"setparams={sp['setparams']}")
        cmd = ["ffmpeg", "-hide_banner", "-y", "-loop", "1", "-i", str(ref), "-t", "2",
               "-r", "24", "-vf", vf, "-c:v", "libx264", "-preset", "fast", "-crf", "12",
               "-movflags", "+faststart", str(destino)]
        _rodar(cmd).check_returncode()
        sonda = _rodar(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                        "stream=color_space,color_primaries,color_transfer,color_range",
                        "-of", "json", str(destino)])
        saida[nome] = {"arquivo": destino.name, "dados": sp["matriz"],
                       "probe": (json.loads(sonda.stdout).get("streams") or [{}])[0]}
    return saida


def medir_proxy(fonte: Path | None) -> dict:
    """Tempo de um proxy com os MESMOS argumentos de generate_video_proxy (CPU)."""
    SAIDA.mkdir(parents=True, exist_ok=True)
    if fonte is None:
        fonte = SAIDA / "fonte_1080p_10s.mp4"
        if not fonte.exists():
            _rodar(["ffmpeg", "-hide_banner", "-y", "-f", "lavfi", "-i",
                    "testsrc2=s=1920x1080:r=30:d=10", "-c:v", "libx264", "-preset", "fast",
                    "-crf", "18", "-pix_fmt", "yuv420p", str(fonte)]).check_returncode()
    dur = float(_rodar(["ffprobe", "-v", "error", "-show_entries", "format=duration",
                        "-of", "default=nw=1:nk=1", str(fonte)]).stdout.strip() or 0)
    destino = SAIDA / "proxy_teste.mp4"
    vf = ("scale=1280:720:force_original_aspect_ratio=decrease,"
          "pad=1280:720:(ow-iw)/2:(oh-ih)/2")
    t0 = time.perf_counter()
    r = _rodar(["ffmpeg", "-hide_banner", "-y", "-i", str(fonte), "-vf", vf, "-c:v", "libx264",
                "-preset", "fast", "-crf", "23", "-an", str(destino)], timeout=3600)
    gasto = time.perf_counter() - t0
    return {"fonte": str(fonte), "duracao_fonte_s": round(dur, 3), "tempo_s": round(gasto, 3),
            "razao": round(gasto / dur, 3) if dur else None, "ok": r.returncode == 0}


PAGINA = r"""<!doctype html><html lang="pt-BR"><meta charset="utf-8">
<title>Medicao de cor (G0)</title>
<style>body{font:13px system-ui;margin:16px;background:#1b1b1b;color:#ddd}
table{border-collapse:collapse}td,th{border:1px solid #444;padding:4px 8px;text-align:right}
pre{background:#111;padding:8px;max-width:900px;white-space:pre-wrap}</style>
<h1 style="font-size:15px">Medicao de cor no navegador (G0)</h1>
<p id="st">medindo...</p><table id="t"><tr><th>amostra</th><th>dados</th><th>PSNR vs ref (dB)</th>
<th>PSNR vs 709 lido como 601 (dB)</th><th>max_abs</th><th>parece</th></tr></table><pre id="j"></pre>
<script>
const AMOSTRAS = __AMOSTRAS__;
const W = 1280, H = 720;
function rgbDe(src){return new Promise(ok=>{const i=new Image();i.onload=()=>{const c=new OffscreenCanvas(W,H);
 const x=c.getContext('2d');x.drawImage(i,0,0);ok(x.getImageData(0,0,W,H).data)};i.src=src})}
function quadroDe(src){return new Promise((ok,erro)=>{const v=document.createElement('video');v.muted=true;
 v.src=src;v.onerror=()=>erro(src);v.onloadeddata=()=>{v.currentTime=0.5};v.onseeked=()=>{
 const c=new OffscreenCanvas(W,H);const x=c.getContext('2d');x.drawImage(v,0,0,W,H);
 ok(x.getImageData(0,0,W,H).data)}})}
function psnr(a,b){let s=0,m=0,n=0;for(let i=0;i<a.length;i+=4)for(let k=0;k<3;k++){const d=a[i+k]-b[i+k];
 s+=d*d;n++;if(Math.abs(d)>m)m=Math.abs(d)}const mse=s/n;return [mse?10*Math.log10(65025/mse):99,m]}
// Referencia "709 lido como 601": o que se ve se o navegador usar a matriz errada.
function errado601(ref){const o=new Uint8ClampedArray(ref.length);for(let i=0;i<ref.length;i+=4){
 const r=ref[i]/255,g=ref[i+1]/255,b=ref[i+2]/255;const y=.2126*r+.7152*g+.0722*b;
 const cb=(b-y)/1.8556,cr=(r-y)/1.5748;o[i]=255*(y+1.402*cr);
 o[i+1]=255*(y-.344136*cb-.714136*cr);o[i+2]=255*(y+1.772*cb);o[i+3]=255}return o}
// Centro das 7 barras 75% (y=150, 20x20): longe das bordas, onde o croma 4:2:0
// e o filtro de reamostragem do navegador dominam o PSNR do quadro inteiro.
function centros(a,b){let m=0,s=0,n=0;const lb=960/7;for(let k=0;k<7;k++){const cx=Math.round(160+(k+.5)*lb);
 for(let y=140;y<160;y++)for(let x=cx-10;x<cx+10;x++){const i=(y*W+x)*4;for(let c=0;c<3;c++){
 const d=Math.abs(a[i+c]-b[i+c]);s+=d;n++;if(d>m)m=d}}}return [m,+(s/n).toFixed(2)]}
(async()=>{const ref=await rgbDe(AMOSTRAS.referencia);const ruim=errado601(ref);const res={
 navegador:navigator.userAgent,quando:new Date().toISOString(),amostras:{}};
 for(const nome of ['semtag','bt709','bt601']){const a=AMOSTRAS[nome];try{const q=await quadroDe(a.arquivo);
  const [p,m]=psnr(q,ref);const [p2]=psnr(q,ruim);const [cm,cmed]=centros(q,ref);const [cm6]=centros(q,ruim);
  const parece=cm<=4?'certo':(cm6<cm?'709 lido como 601':'outro');
  res.amostras[nome]={dados:a.dados,probe:a.probe,psnr_ref_db:+p.toFixed(2),psnr_601_db:+p2.toFixed(2),
   max_abs:m,centros_max_abs:cm,centros_media_abs:cmed,centros_max_abs_vs_601:cm6,parece};
  document.getElementById('t').insertAdjacentHTML('beforeend',`<tr><td>${nome}</td><td>${a.dados}</td>
   <td>${p.toFixed(2)}</td><td>${p2.toFixed(2)}</td><td>${m} (centros ${cm})</td><td>${parece}</td></tr>`)}
  catch(e){res.amostras[nome]={erro:String(e)}}}
 document.getElementById('j').textContent=JSON.stringify(res,null,2);
 try{await fetch('/resultado',{method:'POST',body:JSON.stringify(res)});
  document.getElementById('st').textContent='pronto; resultado gravado em data/medicoes_cor/resultado_navegador.json'}
 catch(e){document.getElementById('st').textContent='pronto; copie o JSON abaixo'}})();
</script></html>"""


class _Servidor(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(SAIDA), **kw)

    def do_POST(self):  # noqa: N802 (nome do http.server)
        if self.path != "/resultado":
            self.send_error(404)
            return
        corpo = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        dados = json.loads(corpo.decode("utf-8"))
        (SAIDA / "resultado_navegador.json").write_text(
            json.dumps(dados, indent=2, ensure_ascii=False), encoding="utf-8")
        print("[medir_cor] resultado do navegador gravado:")
        for nome, a in (dados.get("amostras") or {}).items():
            print(f"  {nome:7s} {a}")
        self.send_response(204)
        self.end_headers()

    def log_message(self, *_a):
        pass


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--servir", action="store_true", help="sobe http://127.0.0.1:8765 com a pagina")
    ap.add_argument("--sem-navegador", action="store_true", help="com --servir, nao abre o navegador")
    ap.add_argument("--fonte", type=Path, help="bruto real para medir o tempo do proxy")
    ap.add_argument("--pular-proxy", action="store_true")
    args = ap.parse_args()

    rel = {"quando": datetime.now(timezone.utc).isoformat(timespec="seconds"),
           "maquina": platform.node(), "so": platform.platform(), "ffmpeg": medir_ffmpeg()}
    if not rel["ffmpeg"].get("ffmpeg"):
        print(json.dumps(rel, indent=2, ensure_ascii=False))
        return 1
    rel["amostras"] = gerar_amostras()
    if not args.pular_proxy:
        rel["proxy"] = medir_proxy(args.fonte)
    (SAIDA / "medir_cor.json").write_text(json.dumps(rel, indent=2, ensure_ascii=False),
                                          encoding="utf-8")
    pagina = {"referencia": rel["amostras"]["referencia"],
              **{n: {"arquivo": rel["amostras"][n]["arquivo"], "dados": rel["amostras"][n]["dados"],
                     "probe": rel["amostras"][n]["probe"]} for n in AMOSTRAS}}
    (SAIDA / "index.html").write_text(PAGINA.replace("__AMOSTRAS__", json.dumps(pagina)),
                                      encoding="utf-8")
    print(json.dumps(rel, indent=2, ensure_ascii=False))
    print(f"\n[medir_cor] gravado em {SAIDA / 'medir_cor.json'}")

    if args.servir:
        url = f"http://127.0.0.1:{PORTA}/index.html"
        srv = http.server.ThreadingHTTPServer(("127.0.0.1", PORTA), _Servidor)
        print(f"[medir_cor] abra no Edge: {url}  (Ctrl+C encerra)")
        if not args.sem_navegador:
            webbrowser.open(url)
        try:
            srv.serve_forever()
        except KeyboardInterrupt:
            pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
