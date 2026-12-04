#Requires -Version 5.1
<#
.SYNOPSIS
  DGX Spark 监控面板 · Windows x86_64 一键部署
.DESCRIPTION
  部署内容（面板侧，全在本机）：
    1. 前端生产构建（dist/）+ 零依赖静态服务器 :8080
    2. 控制面网关 :9000（GATEWAY_DATA_MODE / CLUSTER_ID 可配）
  常驻方式：计划任务（开机自启，当前用户），无需任何第三方组件。
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File deploy\panel\windows-install.ps1
  powershell -ExecutionPolicy Bypass -File deploy\panel\windows-install.ps1 -ClusterId spark-solo -DataMode real -WebPort 80
  powershell -ExecutionPolicy Bypass -File deploy\panel\windows-install.ps1 -NoAutostart   # 只部署不开机自启
#>
param(
  [string]$ClusterId = 'spark-quad',
  [ValidateSet('real','sim')] [string]$DataMode = 'real',
  [int]$GatewayPort = 9000,
  [int]$WebPort = 8080,
  [string]$ApiMode = 'http',          # 前端数据源：http=真实网关 / mock=内置模拟
  [switch]$NoAutostart
)
$ErrorActionPreference = 'Stop'
$Root = Resolve-Path (Join-Path $PSScriptRoot '..\..')
function Info($m) { Write-Host "[+] $m" -ForegroundColor Green }
function Warn($m) { Write-Host "[!] $m" -ForegroundColor Yellow }
function Die($m)  { Write-Host "[x] $m" -ForegroundColor Red; exit 1 }

# ---------- 1. 环境检查 ----------
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Die '未找到 Node.js，请安装 >= 18：https://nodejs.org' }
$nodeVer = [int]((node -v) -replace 'v(\d+)\..*','$1')
if ($nodeVer -lt 18) { Die "Node.js 版本过低（v$nodeVer），需要 >= 18" }
Info "Node.js $(node -v) ✓"

# ---------- 2. 依赖与构建 ----------
Push-Location $Root
Info '安装依赖（npm ci）…'
npm ci --no-audit --no-fund
if ($LASTEXITCODE -ne 0) {
  Die "npm ci 失败（exit $LASTEXITCODE）。若报 EPERM/文件被占用：请先停止正在运行的 dev server 或其他 node 进程再重试"
}
Info '构建前端（npm run build）…'
npm run build
if ($LASTEXITCODE -ne 0) { Die "npm run build 失败（exit $LASTEXITCODE），请先修复构建错误" }
if (-not (Test-Path 'dist\index.html')) { Die '构建失败：dist\index.html 不存在' }

# ---------- 3. 前端数据源配置 ----------
Set-Content -Path '.env.local' -Encoding utf8 -Value @"
VITE_CLUSTER_API_MODE=$ApiMode
"@
Info ".env.local → VITE_CLUSTER_API_MODE=$ApiMode"

# ---------- 4. 生成启动脚本 ----------
$nodeExe = (Get-Command node).Source
@"
@echo off
set GATEWAY_DATA_MODE=$DataMode
set CLUSTER_ID=$ClusterId
set PORT=$GatewayPort
cd /d "$Root"
"$nodeExe" server\gateway.mjs
"@ | Set-Content -Path "$Root\run-gateway.cmd" -Encoding ascii

@"
@echo off
set PORT=$WebPort
cd /d "$Root"
"$nodeExe" server\static.mjs
"@ | Set-Content -Path "$Root\run-web.cmd" -Encoding ascii
Info '已生成 run-gateway.cmd / run-web.cmd'

# ---------- 5. 注册计划任务（开机自启）----------
$tasks = @(
  @{ Name = 'DSpark-Gateway'; Cmd = "$Root\run-gateway.cmd" },
  @{ Name = 'DSpark-Web';     Cmd = "$Root\run-web.cmd" }
)
foreach ($t in $tasks) {
  if ($NoAutostart) { continue }
  schtasks /delete /tn $t.Name /f 2>$null | Out-Null
  schtasks /create /tn $t.Name /tr "cmd /c `"$($t.Cmd)`"" /sc onlogon /rl limited /f | Out-Null
  schtasks /run /tn $t.Name | Out-Null
  Info "计划任务 $($t.Name) 已注册并启动"
}
if ($NoAutostart) {
  Warn '已跳过开机自启（-NoAutostart）。手动启动：双击 run-gateway.cmd 与 run-web.cmd'
}

# ---------- 6. 健康检查 ----------
Start-Sleep -Seconds 3
try {
  $null = Invoke-WebRequest -Uri "http://localhost:$WebPort/" -UseBasicParsing -TimeoutSec 5
  Info "前端就绪：http://localhost:$WebPort/"
} catch { Warn "前端尚未响应，稍后在浏览器打开 http://localhost:$WebPort/ 确认" }
try {
  $null = Invoke-WebRequest -Uri "http://localhost:$GatewayPort/api/cluster/state" -UseBasicParsing -TimeoutSec 5
  Info "网关就绪：http://localhost:$GatewayPort/ （集群 $ClusterId · 模式 $DataMode）"
} catch { Warn '网关尚未响应（real 模式下若节点不可达属正常，看事件日志）' }

Info '部署完成。卸载：powershell -File deploy\panel\windows-uninstall.ps1'
Pop-Location
