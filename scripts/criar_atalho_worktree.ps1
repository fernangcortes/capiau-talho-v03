# CapIAu-Talho - Cria atalho com icone oficial para abrir worktrees com os dados principais
param(
    [string]$WorktreePath = "",
    [int]$Port = 8002,
    [string]$NomeAtalho = "CapIAu (Worktrees)"
)

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$MainRoot = Split-Path -Parent $ScriptDir
$LauncherScript = Join-Path $ScriptDir "abrir_worktree.ps1"
$IconPath = Join-Path $MainRoot "src\ui\favicon.ico"
$DesktopPath = [Environment]::GetFolderPath("Desktop")

if (-not (Test-Path $LauncherScript)) {
    throw "Launcher nao encontrado em: $LauncherScript"
}

$argParts = @("-ExecutionPolicy", "Bypass", "-File", "`"$LauncherScript`"")
# Sem -Port explicito o lancador decide sozinho (8002 para worktrees, 8000 para a main).
if ($PSBoundParameters.ContainsKey("Port")) { $argParts += @("-Port", "$Port") }
if (-not [string]::IsNullOrWhiteSpace($WorktreePath)) {
    $resolvedWt = (Resolve-Path $WorktreePath).Path
    $argParts += @("-WorktreePath", "`"$resolvedWt`"")
}
$Arguments = $argParts -join " "

$Description = if ([string]::IsNullOrWhiteSpace($WorktreePath)) {
    "CapIAu-Talho - Abrir Worktree (porta $Port) com as midias principais"
} else {
    "CapIAu-Talho - Abrir worktree $(Split-Path -Leaf $WorktreePath) (porta $Port)"
}

$WshShell = New-Object -ComObject WScript.Shell

$Targets = @(
    (Join-Path $MainRoot "$NomeAtalho.lnk"),
    (Join-Path $DesktopPath "$NomeAtalho.lnk")
)

foreach ($lnkFile in $Targets) {
    $sc = $WshShell.CreateShortcut($lnkFile)
    $sc.TargetPath = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
    $sc.Arguments = $Arguments
    $sc.WorkingDirectory = $MainRoot
    if (Test-Path $IconPath) {
        $sc.IconLocation = "$IconPath, 0"
    }
    $sc.Description = $Description
    $sc.Save()
    Write-Host "Atalho criado: $lnkFile" -ForegroundColor Green
}
