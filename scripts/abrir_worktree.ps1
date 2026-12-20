# CapIAu-Talho - Launcher para qualquer Worktree usando o banco e midias principais
param(
    [string]$WorktreePath = "",
    [int]$Port = 8002,
    [switch]$Dev
)

$ErrorActionPreference = "Stop"

# Windows PowerShell 5.1 usa codepage OEM (ex.: CP850) ao ler stdout de comandos externos.
# Como o git emite caminhos em UTF-8, sem isso pastas com acento (ex.: "Programação")
# viram mojibake e falham em Resolve-Path / git -C / comparacao com $MainRoot.
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = $utf8NoBom
$OutputEncoding = $utf8NoBom

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$MainRoot = Split-Path -Parent $ScriptDir

function Test-CapiauPort {
    param([int]$TargetPort = 8002, [int]$TimeoutMs = 600)
    try {
        $tcp = New-Object System.Net.Sockets.TcpClient
        $iar = $tcp.BeginConnect("127.0.0.1", $TargetPort, $null, $null)
        $ok = $iar.AsyncWaitHandle.WaitOne($TimeoutMs, $false)
        if ($ok -and $tcp.Connected) {
            $tcp.EndConnect($iar)
            $tcp.Close()
            return $true
        }
        $tcp.Close()
        return $false
    } catch {
        return $false
    }
}

function Get-GitWorktrees {
    param([string]$RepoRoot)
    $lines = & git -c core.quotepath=false -C $RepoRoot worktree list --porcelain 2>$null
    $items = @()
    $cur = $null
    foreach ($line in $lines) {
        if ($line -match "^worktree\s+(.+)$") {
            if ($cur) { $items += $cur }
            $p = ($Matches[1].Trim() -replace "/", "\")
            $cur = [PSCustomObject]@{ Path = $p; Branch = "(detached)" }
        } elseif ($line -match "^branch\s+refs/heads/(.+)$" -and $cur) {
            $cur.Branch = $Matches[1].Trim()
        }
    }
    if ($cur) { $items += $cur }
    return $items
}

function ConvertTo-PsSingleQuoted {
    param([string]$Value)
    return "'" + ($Value -replace "'", "''") + "'"
}

try {
# 1. Resolve qual worktree abrir
if ([string]::IsNullOrWhiteSpace($WorktreePath)) {
    $cwd = (Get-Location).Path
    $isCwdApp = (Test-Path (Join-Path $cwd "src\api\server.py"))
    if ($isCwdApp -and ($cwd.TrimEnd("\") -ine $MainRoot.TrimEnd("\"))) {
        $WorktreePath = $cwd
    } else {
        $all = Get-GitWorktrees -RepoRoot $MainRoot
        # Worktrees de trabalho primeiro; as de sessoes do Claude (.claude\worktrees) vao para o fim.
        $extras = @($all | Where-Object { $_.Path.TrimEnd("\") -ine $MainRoot.TrimEnd("\") } |
            Sort-Object @{ Expression = { $_.Path -like "*\.claude\worktrees\*" } }, Path)
        if ($extras.Count -eq 1) {
            $WorktreePath = $extras[0].Path
        } elseif ($extras.Count -gt 1) {
            Write-Host "`n=== CapIAu-Talho: escolha a worktree para abrir ===`n" -ForegroundColor Cyan
            for ($i = 0; $i -lt $extras.Count; $i++) {
                $w = $extras[$i]
                $frenteRaw = (& git -C $w.Path rev-list --count "main..HEAD" 2>$null | Select-Object -First 1)
                $frente = 0
                [void][int]::TryParse("$frenteRaw", [ref]$frente)
                $sujos = @(& git -C $w.Path status --porcelain 2>$null).Count
                $info = @()
                if ($frente -gt 0) { $info += "$frente commit(s) a frente da main" } else { $info += "sem commits proprios" }
                if ($sujos -gt 0) { $info += "$sujos alteracao(oes) sem commit" }
                if ($w.Path -like "*\.claude\worktrees\*") { $info += "sessao do Claude" }
                $cor = if ($frente -gt 0 -or $sujos -gt 0) { "White" } else { "DarkGray" }
                Write-Host ("  [{0}] {1}" -f ($i + 1), $w.Branch) -ForegroundColor $cor -NoNewline
                Write-Host ("  ({0})" -f ($info -join ", ")) -ForegroundColor DarkGray
            }
            Write-Host ("  [0] main (repositorio principal, porta 8000)") -ForegroundColor DarkGray
            $sel = Read-Host "`nDigite o numero e Enter (Enter vazio = 1)"
            $parsed = 1
            if (-not [string]::IsNullOrWhiteSpace($sel) -and -not [int]::TryParse($sel, [ref]$parsed)) { $parsed = -1 }
            if ($parsed -eq 0) {
                $WorktreePath = $MainRoot
                if (-not $PSBoundParameters.ContainsKey("Port")) { $Port = 8000 }
            } elseif ($parsed -ge 1 -and $parsed -le $extras.Count) {
                $WorktreePath = $extras[$parsed - 1].Path
            } else {
                Write-Host "Numero invalido." -ForegroundColor Red
                Start-Sleep -Seconds 2
                exit 1
            }
        } else {
            $WorktreePath = $MainRoot
            if (-not $PSBoundParameters.ContainsKey("Port")) { $Port = 8000 }
        }
    }
}

$WorktreePath = (Resolve-Path $WorktreePath).Path
if (-not (Test-Path (Join-Path $WorktreePath "src\api\server.py"))) {
    throw "Pasta invalida (nao encontrou src\api\server.py): $WorktreePath"
}

$BranchName = (& git -C $WorktreePath branch --show-current 2>$null | Select-Object -First 1)
if ([string]::IsNullOrWhiteSpace($BranchName)) { $BranchName = Split-Path -Leaf $WorktreePath }

# 2. Servidores CapIAu ja abertos: o uvicorn recebe --app-dir <pasta>, entao a linha de
#    comando diz de qual worktree cada um e. Mesma worktree = so abre o navegador.
function Get-CapiauServidores {
    $procs = Get-CimInstance Win32_Process -Filter "Name like 'python%'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -match "uvicorn" -and $_.CommandLine -match "src\.api\.server:app" }
    foreach ($p in $procs) {
        $porta = if ($p.CommandLine -match "--port\s+(\d+)") { [int]$Matches[1] } else { 8000 }
        $pasta = ""
        if ($p.CommandLine -match '--app-dir\s+(?:"([^"]+)"|''([^'']+)''|(\S+))') {
            $pasta = ($Matches[1], $Matches[2], $Matches[3] | Where-Object { $_ } | Select-Object -First 1).TrimEnd("\")
        } elseif ($porta -eq 8000) {
            # Instancia aberta pelo launch_capiau.ps1 (sem --app-dir) roda na main
            $pasta = $MainRoot.TrimEnd("\")
        }
        [PSCustomObject]@{ Porta = $porta; Pasta = $pasta }
    }
}

$servidores = @(Get-CapiauServidores)
$jaAberto = $servidores | Where-Object { $_.Pasta -and ($_.Pasta -ieq $WorktreePath.TrimEnd("\")) } | Select-Object -First 1
if ($jaAberto -and (Test-CapiauPort -TargetPort $jaAberto.Porta -TimeoutMs 800)) {
    Write-Host "$BranchName ja esta rodando em http://127.0.0.1:$($jaAberto.Porta) - abrindo navegador..." -ForegroundColor Green
    Start-Process "http://127.0.0.1:$($jaAberto.Porta)"
    exit 0
}

# Porta ocupada por outra coisa: procura a proxima livre
while (Test-CapiauPort -TargetPort $Port -TimeoutMs 400) { $Port++ }

# Banco/Qdrant sao compartilhados: dois CapIAu abertos ao mesmo tempo disputam o lock do Qdrant
$outrasPortas = @($servidores | ForEach-Object { $_.Porta })
if (Test-CapiauPort -TargetPort 8000 -TimeoutMs 400) { $outrasPortas += 8000 }
$outrasPortas = @($outrasPortas | Sort-Object -Unique)
if ($outrasPortas.Count -gt 0) {
    Write-Host "`nATENCAO: ja ha outro CapIAu aberto (porta $($outrasPortas -join ', '))." -ForegroundColor Yellow
    Write-Host "Os dois usam o mesmo Qdrant: as buscas podem dar erro 500. Feche o outro se for testar busca." -ForegroundColor Yellow
    Start-Sleep -Seconds 4
}

# 3. Aponta banco, midias e cache para o repositorio principal (talho\data)
$PythonExe = Join-Path $MainRoot ".venv\Scripts\python.exe"
if (-not (Test-Path $PythonExe)) { $PythonExe = "python" }

$MainEnvPath = Join-Path $MainRoot ".env"
$DbPath = Join-Path $MainRoot "data\capiau.db"
$OriginalsDir = Join-Path $MainRoot "data\originals"
$ProxiesDir = Join-Path $MainRoot "data\proxies"
$CacheDir = Join-Path $MainRoot "data\cache"
$ExportsDir = Join-Path $MainRoot "data\exports"
$WatchDir = Join-Path $MainRoot "watch"
$QdrantPath = Join-Path $MainRoot "data\qdrant.db"

$ReloadFlag = if ($Dev) { " --reload" } else { "" }
$WinTitle = "CapIAu Worktree - $BranchName (porta $Port)"

$qWorktreePath = ConvertTo-PsSingleQuoted $WorktreePath
$qWinTitle = ConvertTo-PsSingleQuoted $WinTitle
$qMainEnvPath = ConvertTo-PsSingleQuoted $MainEnvPath
$qDbPath = ConvertTo-PsSingleQuoted $DbPath
$qOriginalsDir = ConvertTo-PsSingleQuoted $OriginalsDir
$qProxiesDir = ConvertTo-PsSingleQuoted $ProxiesDir
$qCacheDir = ConvertTo-PsSingleQuoted $CacheDir
$qExportsDir = ConvertTo-PsSingleQuoted $ExportsDir
$qWatchDir = ConvertTo-PsSingleQuoted $WatchDir
$qQdrantPath = ConvertTo-PsSingleQuoted $QdrantPath
$qBranchName = ConvertTo-PsSingleQuoted $BranchName
$qMainData = ConvertTo-PsSingleQuoted (Join-Path $MainRoot "data")
$qPythonExe = ConvertTo-PsSingleQuoted $PythonExe

$LaunchScript = @"
Set-Location $qWorktreePath
`$host.UI.RawUI.WindowTitle = $qWinTitle
`$mainEnv = $qMainEnvPath
if ((Test-Path `$mainEnv) -and -not (Test-Path (Join-Path $qWorktreePath '.env'))) {
    Get-Content -Encoding UTF8 `$mainEnv | ForEach-Object {
        `$line = `$_.Trim()
        if (`$line -and -not `$line.StartsWith('#') -and `$line -match '^([A-Za-z_][A-Za-z0-9_]*)=(.*)$') {
            `$k = `$Matches[1]
            `$v = `$Matches[2].Trim()
            if ((`$v.StartsWith('"') -and `$v.EndsWith('"')) -or (`$v.StartsWith("'") -and `$v.EndsWith("'"))) {
                `$v = `$v.Substring(1, `$v.Length - 2)
            }
            [Environment]::SetEnvironmentVariable(`$k, `$v, 'Process')
        }
    }
}
`$env:PYTHONPATH = $qWorktreePath
`$env:CAPIAU_DB_PATH = $qDbPath
`$env:CAPIAU_ORIGINALS_DIR = $qOriginalsDir
`$env:CAPIAU_PROXIES_DIR = $qProxiesDir
`$env:CAPIAU_CACHE_DIR = $qCacheDir
`$env:CAPIAU_EXPORTS_DIR = $qExportsDir
`$env:CAPIAU_WATCH_FOLDER = $qWatchDir
`$env:CAPIAU_QDRANT_DB = $qQdrantPath
# O .env da main traz capiau_PROXIES=./data/proxies etc. (relativos). No Windows o nome de
# variavel nao diferencia maiusculas, e src/config.py le CAPIAU_PROXIES antes de CAPIAU_PROXIES_DIR:
# sem as linhas abaixo o banco vinha da main, mas proxies/originais/cache apontavam para a
# worktree vazia (midias com 404). Sobrescreve os nomes de maior prioridade com caminhos absolutos.
`$env:CAPIAU_DB = $qDbPath
`$env:CAPIAU_WATCH = $qWatchDir
`$env:CAPIAU_ORIGINALS = $qOriginalsDir
`$env:CAPIAU_PROXIES = $qProxiesDir
`$env:CAPIAU_CACHE = $qCacheDir
`$env:CAPIAU_EXPORTS = $qExportsDir
Write-Host ("CapIAu-Talho | Branch: " + $qBranchName + " | Porta: $Port") -ForegroundColor Cyan
Write-Host ("Dados compartilhados: " + $qMainData) -ForegroundColor DarkGray
& $qPythonExe -m uvicorn src.api.server:app --app-dir $qWorktreePath --host 127.0.0.1 --port $Port$ReloadFlag
"@

$EncodedCmd = [Convert]::ToBase64String([System.Text.Encoding]::Unicode.GetBytes($LaunchScript))
Start-Process powershell.exe -ArgumentList "-NoExit", "-ExecutionPolicy", "Bypass", "-EncodedCommand", $EncodedCmd -WorkingDirectory $WorktreePath

Write-Host "Iniciando $BranchName em http://127.0.0.1:$Port ..." -ForegroundColor Cyan
for ($i = 0; $i -lt 50; $i++) {
    Start-Sleep -Milliseconds 500
    if (Test-CapiauPort -TargetPort $Port -TimeoutMs 400) {
        Start-Process "http://127.0.0.1:$Port"
        exit 0
    }
}

Start-Process "http://127.0.0.1:$Port"
} catch {
    Write-Host "`nERRO ao abrir worktree: $($_.Exception.Message)" -ForegroundColor Red
    Read-Host "Pressione Enter para fechar"
    exit 1
}
