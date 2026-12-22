param(
  [string]$Installed=(Join-Path $env:LOCALAPPDATA 'Programs\CoupangLedgerPC\1.0.0'),
  [string]$OutDir=(Join-Path $PSScriptRoot 'build\update')
)
# 12월 18일 Windows x64 실행기와 새 PC 장부 파일로 별도 검사용 폴더를 만든다.
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot -Parent
$src=Join-Path $root 'collector'
$web=Join-Path $root 'web'
$launcher='쿠팡 PC 장부.exe'
$files=@($launcher,'node.exe','Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.WinForms.dll','WebView2Loader.dll','WebView2-LICENSE.txt','WebView2-NOTICE.txt')
foreach($f in $files){
  if(!(Test-Path -LiteralPath (Join-Path $Installed $f) -PathType Leaf)){throw "12월 18일 설치 폴더를 확인하세요. 누락 파일 $f"}
}
if(Test-Path -LiteralPath $OutDir){throw '기존 폴더를 보호하기 위해 새 출력 폴더가 필요합니다.'}
if(!(Test-Path -LiteralPath (Join-Path $web 'node_modules\playwright-core\index.js'))){throw 'PC 업데이트 패키지 또는 web의 npm ci 결과가 필요합니다.'}
if((& (Join-Path $Installed 'node.exe') -p 'process.platform+"-"+process.arch+"-"+process.versions.node.split(".")[0]') -ne 'win32-x64-24'){throw 'Windows x64 Node.js 24가 필요합니다.'}
$venv=Join-Path $PSScriptRoot 'build\py312'
$python=Join-Path $venv 'Scripts\python.exe'
& py.exe -3.12 -m venv $venv
if($LASTEXITCODE -ne 0){throw 'Python 3.12 설치를 확인하세요.'}
& $python -m pip install -r (Join-Path $src 'requirements-app.txt') pyinstaller
if($LASTEXITCODE -ne 0){throw '수집기 빌드 도구 설치 실패'}
& $python (Join-Path $src 'build_exe.py')
if($LASTEXITCODE -ne 0){throw '수집기 생성 실패'}
New-Item -ItemType Directory -Path $OutDir -Force | Out-Null
foreach($f in $files){Copy-Item -LiteralPath (Join-Path $Installed $f) -Destination $OutDir}
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'host.mjs') -Destination $OutDir
& (Join-Path $PSScriptRoot 'copy-runtime.ps1') -OutDir $OutDir
$test=Start-Process -FilePath (Join-Path $OutDir $launcher) -ArgumentList '--check' -WorkingDirectory $OutDir -WindowStyle Hidden -Wait -PassThru
if($test.ExitCode -ne 0){throw "임시 장부 시작 검사 실패 $($test.ExitCode)"}
Write-Output "준비 완료. 기존 설치와 바로가기는 유지됩니다. 새 폴더 $OutDir"
