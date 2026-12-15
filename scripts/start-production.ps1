# Supervisor de Producción Windows PowerShell 5.1 para Pulso Quant Pro v3.1
$ErrorActionPreference = "Continue"
$ProjectDir = Split-Path -Parent $PSScriptRoot
Set-Location $ProjectDir

Write-Host "=== INICIANDO PULSO QUANT PRO v3.1 EN PRODUCCION (TIEMPO REAL) ===" -ForegroundColor Cyan

$nodeProc = Start-Process -FilePath "node" -ArgumentList "src/server.js" -WorkingDirectory $ProjectDir -PassThru -NoNewWindow
Write-Host "Servidor Node iniciado (PID: $($nodeProc.Id)) en http://localhost:3847" -ForegroundColor Green

$cfPath = "C:\Program Files (x86)\cloudflared\cloudflared.exe"
$emptyCfg = Join-Path $ProjectDir "cloudflared.empty.yml"
if (Test-Path $cfPath) {
  Write-Host "Iniciando tunel HTTPS publico con cloudflared (HTTP2 limpio)..." -ForegroundColor Yellow
  & $cfPath tunnel --config $emptyCfg --protocol http2 --url http://127.0.0.1:3847 --no-autoupdate
} else {
  Wait-Process -Id $nodeProc.Id
}
