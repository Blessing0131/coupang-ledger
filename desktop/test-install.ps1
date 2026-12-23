# GitHub의 빈 Windows에서만 돌린다. 설치와 바로가기, 시작 등록을 실제로 바꾸므로 사용하는 PC에서는 실행하지 않는다.
$ErrorActionPreference='Stop'
if(!$env:GITHUB_ACTIONS){throw '사용하는 PC에서는 실행하지 마세요. GitHub 자동 검사 전용입니다.'}
$zip=Join-Path $env:RUNNER_TEMP 'webview2.zip'
[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12
(New-Object Net.WebClient).DownloadFile('https://www.nuget.org/api/v2/package/Microsoft.Web.WebView2/1.0.4402.50',$zip)

$data=Join-Path $env:LOCALAPPDATA 'CoupangLedgerPC'
New-Item -ItemType Directory -Path $data -Force | Out-Null
$sample=Join-Path $data 'sample.txt'
Set-Content -Encoding UTF8 -LiteralPath $sample -Value '가상 자료'
$link=Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) '쿠팡 PC 장부.lnk'
$run='HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
. (Join-Path $PSScriptRoot 'shortcut.ps1')
function Get-Target {[LedgerShortcut]::Target($link)}

& "$PSScriptRoot\build.ps1" -SdkZip $zip
& "$PSScriptRoot\install.ps1" -Source "$PSScriptRoot\build\app"
$old=Get-Target
$oldRun='"C:\old\CoupangLedger.exe" --minimized'
if(!(Test-Path -LiteralPath $run)){New-Item -Path $run -Force | Out-Null}
Set-ItemProperty -LiteralPath $run -Name CoupangLedger -Value $oldRun

& "$PSScriptRoot\prepare-update.ps1"
& "$PSScriptRoot\switch-update.ps1"
$new=Get-Target
if($new -eq $old -or !(Test-Path -LiteralPath $new)){throw '바로가기가 새 버전으로 바뀌지 않았습니다.'}
$startup=Get-ItemPropertyValue -LiteralPath $run -Name CoupangLedger
if($startup -notlike ('*'+(Split-Path $new -Parent)+'*')){throw '시작 등록이 새 수집기로 바뀌지 않았습니다.'}

# 설치한 그대로 서버를 켜서 화면과 저장, 백업을 확인한다.
$folder=Split-Path $new -Parent
$check=Join-Path $env:RUNNER_TEMP 'installed.mjs'
Set-Content -Encoding UTF8 -LiteralPath $check -Value @'
import {pathToFileURL} from 'node:url';
import {join} from 'node:path';
import {mkdtempSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
const root=process.argv[2],folder=mkdtempSync(join(tmpdir(),'installed '));
const {startLedger}=await import(pathToFileURL(join(root,'web','pc','server.mjs')).href);
const app=await startLedger({file:join(folder,'daily.sqlite3'),downloadsFolder:folder,autoBackups:true});
const get=async path=>{const r=await fetch(app.url+path);if(!r.ok)throw Error(path+' '+r.status);return r;};
const state=await (await get('/api/state')).json();
if(state.backup.error||!existsSync(join(folder,'백업','auto-'+state.today,'daily.sqlite3')))throw Error('자동 백업 실패');
if((await (await get('/api/backups')).json()).backups.length!==1)throw Error('백업 목록 실패');
for(const path of ['/','/app.js','/pc-ledger/index.html'])await get(path);
await app.close();
console.log('설치한 PC 장부 화면과 백업 확인');
process.exit(0);
'@
& (Join-Path $folder 'node.exe') --no-warnings $check $folder
if($LASTEXITCODE -ne 0){throw '설치한 PC 장부를 켜지 못했습니다.'}

& "$PSScriptRoot\switch-update.ps1" -Rollback
if((Get-Target) -ne $old){throw '이전 바로가기로 돌아가지 않았습니다.'}
if((Get-ItemPropertyValue -LiteralPath $run -Name CoupangLedger) -ne $oldRun){throw '이전 시작 등록으로 돌아가지 않았습니다.'}
if((Get-Content -Encoding UTF8 -LiteralPath $sample) -ne '가상 자료'){throw '장부 자료 폴더가 바뀌었습니다.'}
Write-Output '설치, 전환, 복귀 확인'
