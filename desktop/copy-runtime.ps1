param([Parameter(Mandatory=$true)][string]$OutDir)
$ErrorActionPreference='Stop'
$src=Split-Path $PSScriptRoot -Parent
$web=Join-Path $src 'web'
$webOut=Join-Path $OutDir 'web'
$pcOut=Join-Path $webOut 'pc'
$mods=Join-Path $webOut 'node_modules'
$assets=Join-Path $webOut 'public'
New-Item -ItemType Directory -Path $pcOut,$mods,$assets -Force | Out-Null
foreach($part in @('ads','history','inbox','ledger','online-sync','prepare-online','server','store','wing','smartstore','naver','yesterday','browser-reports','verify-receipt')){
    Copy-Item -LiteralPath (Join-Path $web "pc\$part.mjs") -Destination $pcOut
}
Copy-Item -LiteralPath (Join-Path $web 'pc\public'),(Join-Path $web 'pc\lib') -Destination $pcOut -Recurse
Copy-Item -LiteralPath (Join-Path $web 'public\pc-ledger') -Destination $assets -Recurse
foreach($dep in @('read-excel-file','fflate','saxen','unzipper-esm','graceful-fs','node-int64','worker-f','bcryptjs','playwright-core')){
    Copy-Item -LiteralPath (Join-Path $web "node_modules\$dep") -Destination $mods -Recurse
}
$collector=Join-Path $src 'collector\dist\CoupangLedger.exe'
if(!(Test-Path -LiteralPath $collector)){throw 'collector에서 python build_exe.py로 새 수집기를 먼저 빌드하세요.'}
$collectorOut=Join-Path $OutDir 'collector'
New-Item -ItemType Directory -Path $collectorOut -Force | Out-Null
Copy-Item -LiteralPath $collector -Destination $collectorOut
$privateFiles=Get-ChildItem $OutDir -File -Recurse -Force | Where-Object {
    $_.Name -match '^\.naver\.env|^naver-status\.json$|^\.env|\.sqlite3?$|\.db$|\.csv$|\.xlsx?$|^(history|confirmed-ads|ledger|ledger-2026|report-pages|yesterday-check)\.json$'
}
if($privateFiles){throw '개인 파일 포함 여부를 확인하세요.'}
