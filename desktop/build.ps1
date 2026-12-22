param(
    [Parameter(Mandatory=$true)][string]$SdkZip,
    [string]$NodeExe=(Get-Command node.exe -ErrorAction Stop).Source,
    [string]$OutDir=(Join-Path $PSScriptRoot 'build\app')
)
$ErrorActionPreference='Stop'
$hash='CE932A5FC2E49A050839434EEC3D31F8FF0B7CB8E2FFCC79CB541B256F4B1F2B'
if ((Get-FileHash -LiteralPath $SdkZip).Hash -ne $hash){ throw 'WebView2 SDK 버전을 확인하세요.' }
if ((& $NodeExe -p 'process.platform+"-"+process.arch+"-"+process.versions.node.split(".")[0]') -ne 'win32-x64-24'){ throw 'Windows x64 Node.js 24가 필요합니다.' }
$stage=Join-Path $PSScriptRoot 'build'
$sdk=Join-Path $stage 'sdk-1.0.4402.50'
if ((Test-Path -LiteralPath $OutDir) -and (Get-ChildItem -LiteralPath $OutDir -Force)){ throw '새 출력 폴더를 선택하세요.' }
New-Item -ItemType Directory -Path $stage,$OutDir -Force | Out-Null
Expand-Archive -LiteralPath $SdkZip -DestinationPath $sdk -Force
$loader=Join-Path $sdk 'runtimes\win-x64\native\WebView2Loader.dll'
$signature=Get-AuthenticodeSignature $loader
if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'CN=Microsoft Corporation'){throw 'WebView2 서명 확인 필요'}
$lib=Join-Path $sdk 'lib\net462'
$core=Join-Path $lib 'Microsoft.Web.WebView2.Core.dll'
$forms=Join-Path $lib 'Microsoft.Web.WebView2.WinForms.dll'
Copy-Item -LiteralPath $core,$forms,$loader,$NodeExe,(Join-Path $PSScriptRoot 'host.mjs') -Destination $OutDir
Copy-Item -LiteralPath (Join-Path $sdk 'LICENSE.txt') -Destination (Join-Path $OutDir 'WebView2-LICENSE.txt')
Copy-Item -LiteralPath (Join-Path $sdk 'NOTICE.txt') -Destination (Join-Path $OutDir 'WebView2-NOTICE.txt')
& (Join-Path $PSScriptRoot 'copy-runtime.ps1') -OutDir $OutDir
$icon=Join-Path $stage 'ledger.ico'
& (Join-Path $PSScriptRoot 'icon.ps1') -Target $icon
$compiler=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$app=Join-Path $OutDir '쿠팡 PC 장부.exe'
& $compiler /nologo /codepage:65001 /target:winexe /platform:x64 /optimize+ "/out:$app" "/win32icon:$icon" "/win32manifest:$PSScriptRoot\app.manifest" /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Net.Http.dll "/r:$core" "/r:$forms" "$PSScriptRoot\Launcher.cs"
if ($LASTEXITCODE -ne 0){throw '실행 파일 생성 실패'}
$test=Start-Process -FilePath $app -ArgumentList '--check' -WorkingDirectory $OutDir -WindowStyle Hidden -Wait -PassThru
if($test.ExitCode -ne 0){throw "실행 검사 실패 $($test.ExitCode)"}
Write-Output "실행 검사 통과  $app"
