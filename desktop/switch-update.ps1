param(
  [string]$Source=(Join-Path $PSScriptRoot 'build\update'),
  [switch]$Rollback
)
# Use a fresh program directory. The two ledger data folders are never copied or modified.
$ErrorActionPreference='Stop'
$root=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Programs\CoupangLedgerPC'
$link=Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) '쿠팡 PC 장부.lnk'
$exe='쿠팡 PC 장부.exe'
$run='HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$backup=Join-Path $root 'previous-shortcut.lnk'
$state=Join-Path $root 'previous-startup.json'
$shell=New-Object -ComObject WScript.Shell
if(Get-Process -Name '쿠팡 PC 장부','CoupangLedger' -ErrorAction SilentlyContinue){throw 'PC 장부와 트레이 수집기를 먼저 종료하세요.'}
if(Get-NetTCPConnection -LocalPort 49273 -State Listen -ErrorAction SilentlyContinue){throw '기존 PC 장부 서버를 종료하세요.'}
function Restore-LedgerShortcut {
  $saved=Get-Content -Raw -LiteralPath $state | ConvertFrom-Json
  if(!(Test-Path -LiteralPath $backup)){throw '이전 바로가기가 없습니다.'}
  Copy-Item -LiteralPath $backup -Destination $link -Force
  if($saved.startup){Set-ItemProperty -LiteralPath $run -Name CoupangLedger -Value $saved.startup}
  $archive=Join-Path $root ('rollback-'+[guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $archive | Out-Null
  Move-Item -LiteralPath $backup,$state -Destination $archive
}
if($Rollback){Restore-LedgerShortcut; Write-Output '이전 버전으로 복귀했습니다.'; return}
if(!(Test-Path -LiteralPath $link) -or !(Test-Path -LiteralPath $root)){throw '기존 PC 장부 설치와 바로가기를 확인하세요.'}
if((Split-Path ($shell.CreateShortcut($link).TargetPath) -Leaf) -ne $exe){throw '기존 바로가기 대상 확인 필요'}
if(!(Test-Path -LiteralPath (Join-Path $Source 'collector\CoupangLedger.exe'))){throw 'prepare-update.ps1을 먼저 실행하세요.'}
if(Get-ChildItem $Source -Recurse -Force | Where-Object {$_.Name -match '^\.naver\.env|^naver-status\.json$|^\.env|\.sqlite3?$|\.db$|\.csv$|\.xlsx?$|^(ReportProfile|WindowProfile|history.json|confirmed-ads.json)$' -or ($_.Attributes -band [IO.FileAttributes]::ReparsePoint)}){throw '개인 자료나 연결 폴더가 있는 설치본은 사용할 수 없습니다.'}
$new=Join-Path $root ('app-'+[guid]::NewGuid().ToString('N'))
Copy-Item -LiteralPath $Source -Destination $new -Recurse
$target=Join-Path $new $exe
$test=Start-Process -FilePath $target -WorkingDirectory $new -ArgumentList '--check' -Wait -PassThru
if($test.ExitCode -ne 0){throw '시작 검사 실패. 기존 바로가기를 유지합니다.'}
$old=Get-ItemPropertyValue -LiteralPath $run -Name CoupangLedger -ErrorAction SilentlyContinue
if($old -and $old -notmatch '(?i)CoupangLedger\.exe"?\s*(--minimized)?\s*$'){throw '기존 수집기 시작 명령을 확인하세요.'}
if((Test-Path -LiteralPath $state) -or (Test-Path -LiteralPath $backup)){
  $archive=Join-Path $root ('previous-'+[guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $archive | Out-Null
  foreach($f in @($state,$backup)){if(Test-Path -LiteralPath $f){Move-Item -LiteralPath $f -Destination $archive}}
}
Copy-Item -LiteralPath $link -Destination $backup
@{startup=$old} | ConvertTo-Json | Set-Content -Encoding UTF8 -LiteralPath $state
try {
  $shortcut=$shell.CreateShortcut($link)
  $shortcut.TargetPath=$target
  $shortcut.WorkingDirectory=$new
  $shortcut.Save()
  if($shell.CreateShortcut($link).TargetPath -ne $target){throw '바로가기 확인 실패'}
  if($old){
    $cmd='"'+(Join-Path $new 'collector\CoupangLedger.exe')+'" --minimized'
    Set-ItemProperty -LiteralPath $run -Name CoupangLedger -Value $cmd
  }
} catch {Restore-LedgerShortcut; throw}
Write-Output '새 버전 연결 완료. 바탕 화면에서 쿠팡 PC 장부를 여세요.'
