# CapIAu-Talho - Launcher para qualquer Worktree usando o banco e midias principais
param(
    [string]$WorktreePath = "",
    [int]$Port = 8002,
    [switch]$Dev
)

$ErrorActionPreference = "Stop"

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
    $lines = & git -C $RepoRoot worktree list --porcelain 2>$null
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

# 1. Resolve qual worktree abrir
if ([string]::IsNullOrWhiteSpace($WorktreePath)) {
    $cwd = (Get-Location).Path
    $isCwdApp = (Test-Path (Join-Path $cwd "src\api\server.py"))
    if ($isCwdApp -and ($cwd.TrimEnd("\") -ine $MainRoot.TrimEnd("\"))) {
        $WorktreePath = $cwd
    } else {
        $all = Get-GitWorktrees -RepoRoot $MainRoot
        $extras = @($all | Where-Object { $_.Path.TrimEnd("\") -ine $MainRoot.TrimEnd("\") })
        if ($extras.Count -eq 1) {
            $WorktreePath = $extras[0].Path
        } elseif ($extras.Count -gt 1) {
            Write-Host "`n=== CapIAu-Talho: Escolha a Worktree para abrir ===" -ForegroundColor Cyan
            for ($i = 0; $i -lt $all.Count; $i++) {
                $tag = if ($all[$i].Path.TrimEnd("\") -ieq $MainRoot.TrimEnd("\")) { " [main]" } else { "" }
                Write-Host ("  [{0}] {1}{2} -> {3}" -f ($i + 1), $all[$i].Branch, $tag, $all[$i].Path) -ForegroundColor White
            }
            $sel = Read-Host "`nDigite o numero (Enter = 2)"
            $idx = 1
            if (-not [string]::IsNullOrWhiteSpace($sel)) {
                $parsed = 0
                if ([int]::TryParse($sel, [ref]$parsed) -and $parsed -ge 1 -and $parsed -le $all.Count) {
                    $idx = $parsed - 1
                }
            }
            if ($idx -ge $all.Count) { $idx = 0 }
            $WorktreePath = $all[$idx].Path
            if ($WorktreePath.TrimEnd("\") -ieq $MainRoot.TrimEnd("\") -and -not $PSBoundParameters.ContainsKey("Port")) {
                $Port = 8000
            }
        } else {
            $WorktreePath = $MainRoot
            if (-not $PSBoundParameters.ContainsKey("Port")) { $Port = 8000 }
        }
    }
}

$WorktreePath = (Resolve-Path $WorktreePath).Path
if (-not (Test-Path (Join-Path $WorktreePath "src\api\server.py"))) {
    Write-Error "Pasta invalida (nao encontrou src\api\server.py): $WorktreePath"
    exit 1
}

$BranchName = (& git -C $WorktreePath branch --show-current 2>$null)
if ([string]::IsNullOrWhiteSpace($BranchName)) { $BranchName = Split-Path -Leaf $WorktreePath }

# 2. Se a porta escolhida ja estiver respondendo, apenas abre no navegador
if (Test-CapiauPort -TargetPort $Port -TimeoutMs 800) {
    Write-Host "CapIAu ja esta rodando em http://127.0.0.1:$Port - abrindo navegador..." -ForegroundColor Green
    Start-Process "http://127.0.0.1:$Port"
    exit 0
}

# 3. Aponta banco, midias e cache para o repositorio principal (talho\data)
$PythonExe = Join-Path $MainRoot ".venv\Scripts\python.exe"
if (-not (Test-Path $PythonExe)) { $PythonExe = "python" }

$DbPath = Join-Path $MainRoot "data\capiau.db"
$OriginalsDir = Join-Path $MainRoot "data\originals"
$ProxiesDir = Join-Path $MainRoot "data\proxies"
$CacheDir = Join-Path $MainRoot "data\cache"
$ExportsDir = Join-Path $MainRoot "data\exports"
$WatchDir = Join-Path $MainRoot "watch"
$QdrantPath = Join-Path $MainRoot "data\qdrant.db"

$ReloadFlag = if ($Dev) { " --reload" } else { "" }
$WinTitle = "CapIAu Worktree - $BranchName (porta $Port)"

$LaunchScript = @"
Set-Location '$WorktreePath'
`$host.UI.RawUI.WindowTitle = '$WinTitle'
`$env:PYTHONPATH = '$WorktreePath'
`$env:CAPIAU_DB_PATH = '$DbPath'
`$env:CAPIAU_ORIGINALS_DIR = '$OriginalsDir'
`$env:CAPIAU_PROXIES_DIR = '$ProxiesDir'
`$env:CAPIAU_CACHE_DIR = '$CacheDir'
`$env:CAPIAU_EXPORTS_DIR = '$ExportsDir'
`$env:CAPIAU_WATCH_FOLDER = '$WatchDir'
`$env:CAPIAU_QDRANT_DB = '$QdrantPath'
Write-Host 'CapIAu-Talho | Branch: $BranchName | Porta: $Port' -ForegroundColor Cyan
Write-Host 'Dados compartilhados: $MainRoot\data' -ForegroundColor DarkGray
& '$PythonExe' -m uvicorn src.api.server:app --host 127.0.0.1 --port $Port$ReloadFlag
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
