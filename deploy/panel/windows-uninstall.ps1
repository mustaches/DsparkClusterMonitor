#Requires -Version 5.1
<#
.SYNOPSIS
  DGX Spark 监控面板 · Windows 卸载
.DESCRIPTION
  停止并删除计划任务（DSpark-Gateway / DSpark-Web），清理启动脚本与本地配置。
  不会删除项目源码与 node_modules；加 -PurgeDist 可连 dist/ 一并删除。
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File deploy\panel\windows-uninstall.ps1
  powershell -ExecutionPolicy Bypass -File deploy\panel\windows-uninstall.ps1 -PurgeDist
#>
param([switch]$PurgeDist)
$ErrorActionPreference = 'Continue'
$Root = Resolve-Path (Join-Path $PSScriptRoot '..\..')
function Info($m) { Write-Host "[+] $m" -ForegroundColor Green }

foreach ($name in 'DSpark-Gateway', 'DSpark-Web') {
  schtasks /end /tn $name 2>$null | Out-Null
  schtasks /delete /tn $name /f 2>$null | Out-Null
  Info "计划任务 $name 已移除"
}

foreach ($f in 'run-gateway.cmd', 'run-web.cmd', '.env.local') {
  $p = Join-Path $Root $f
  if (Test-Path $p) { Remove-Item $p -Force; Info "已删除 $f" }
}
if ($PurgeDist -and (Test-Path (Join-Path $Root 'dist'))) {
  Remove-Item (Join-Path $Root 'dist') -Recurse -Force
  Info '已删除 dist/'
}
Info '卸载完成。'
