# MediaCrawler 启动器：先扫码登录小红书/抖音（cookies 持久化），再启动 Node 旁路服务。
# 用法：在 yuqing-system 目录下执行  powershell -ExecutionPolicy Bypass -File .\scripts\start-mediacrawler.ps1
# 说明：扫码登录只需首次执行一次，之后 cookies 会保存到 data/<平台>/，旁路可 headless 自动采集。

$ErrorActionPreference = 'Stop'
$PYTHON = if ($env:MC_PYTHON) { $env:MC_PYTHON } else { 'C:\Users\17588\py312\python.exe' }
$MC_HOME = if ($env:MC_HOME) { $env:MC_HOME } else { 'C:\Users\17588\mediacrawler\MediaCrawler-main' }
$env:PLAYWRIGHT_DOWNLOAD_HOST = 'https://npmmirror.com/mirrors/playwright'

if (-not (Test-Path $PYTHON)) { Write-Error "找不到 Python：$PYTHON"; exit 1 }
if (-not (Test-Path (Join-Path $MC_HOME 'main.py'))) { Write-Error "找不到 MediaCrawler：$MC_HOME"; exit 1 }

Write-Host '========================================' -ForegroundColor Cyan
Write-Host ' MediaCrawler 扫码登录（首次必须）' -ForegroundColor Cyan
Write-Host '========================================' -ForegroundColor Cyan
Write-Host '将依次打开浏览器，请用手机 App 扫码登录。' -ForegroundColor Yellow
Write-Host '登录成功后浏览器会自动关闭，然后继续下一个平台。' -ForegroundColor Yellow

$platforms = @('xhs', 'dy')
foreach ($p in $platforms) {
    Write-Host "`n>> 登录平台：$p （浏览器即将打开）" -ForegroundColor Green
    $args = @('main.py', '--platform', $p, '--lt', 'qrcode', '--type', 'search',
              '--keywords', '江西软件职业技术大学', '--headless', 'false',
              '--crawler_max_notes_count', '1', '--get_comment', 'false',
              '--save_data_option', 'json')
    Push-Location $MC_HOME
    try { & $PYTHON @args } finally { Pop-Location }
    Write-Host "<< $p 登录流程结束" -ForegroundColor Green
}

Write-Host "`n========================================" -ForegroundColor Cyan
Write-Host ' 启动 Node 旁路服务（缓存采集结果）' -ForegroundColor Cyan
Write-Host '========================================' -ForegroundColor Cyan
$sidecar = Join-Path $PSScriptRoot 'mediacrawler-sidecar.js'
& node $sidecar
