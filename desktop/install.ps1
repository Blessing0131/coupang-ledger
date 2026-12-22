param([Parameter(Mandatory=$true)][string]$Source)
$ErrorActionPreference='Stop'
$sourceDir=(Resolve-Path -LiteralPath $Source).Path
$desktop=[Environment]::GetFolderPath('DesktopDirectory')
$local=[Environment]::GetFolderPath('LocalApplicationData')
if(!$desktop -or !$local -or $local -ne $env:LOCALAPPDATA){throw '사용자 폴더 확인 필요'}
$dest=Join-Path $local 'Programs\CoupangLedgerPC\1.0.0'
$shortcut=Join-Path $desktop '쿠팡 PC 장부.lnk'
$exeName='쿠팡 PC 장부.exe'
if((Test-Path -LiteralPath $shortcut) -or (Test-Path -LiteralPath $dest) -or (Test-Path -LiteralPath (Join-Path $desktop $exeName))){throw '기존 장부 실행기가 있습니다. 덮어쓰지 않았습니다.'}
if(!(Test-Path -LiteralPath (Join-Path $sourceDir $exeName))){throw '빌드 폴더를 확인하세요.'}
New-Item -ItemType Directory -Path $dest -Force | Out-Null
Get-ChildItem -LiteralPath $sourceDir | ForEach-Object { Copy-Item -LiteralPath $_.FullName -Destination $dest -Recurse }
$target=Join-Path $dest $exeName
foreach($part in @($exeName,'node.exe','host.mjs','WebView2Loader.dll','web\pc\server.mjs','web\pc\public\app.js')){
    if((Get-FileHash -LiteralPath (Join-Path $sourceDir $part)).Hash -ne (Get-FileHash -LiteralPath (Join-Path $dest $part)).Hash){throw '설치 파일 대조 실패'}
}
$check=Start-Process -FilePath $target -ArgumentList '--check' -WorkingDirectory $dest -WindowStyle Hidden -PassThru -Wait
if($check.ExitCode -ne 0){throw "설치 위치 실행 검사 실패 $($check.ExitCode)"}
$shell=New-Object -ComObject WScript.Shell
$link=$shell.CreateShortcut($shortcut)
$link.TargetPath=$target
$link.WorkingDirectory=$dest
$link.IconLocation="$target,0"
$link.Description='일별 판매와 광고비, 옵션 마진, 월 비용을 입력하고 확인합니다.'
$link.Save()
$installed=$shell.CreateShortcut($shortcut)
if($installed.TargetPath -ne $target -or $installed.WorkingDirectory -ne $dest){throw '바로가기 경로 확인 필요'}
Write-Output @($target,$shortcut,'바로가기와 실행 검사 통과')
