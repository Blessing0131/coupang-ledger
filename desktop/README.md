# 쿠팡 PC 장부 실행기

[최신 운영판 적용 및 복구 안내](../docs/OFFICE-OPERATIONS.md)에서 수동 수집 버튼, 월 마감과 스마트스토어 장부를 확인하세요.

바탕 화면의 **쿠팡 PC 장부**를 두 번 클릭합니다. 이미 창이 있으면 앞으로 가져옵니다. 창이 없으면 내 PC의 127.0.0.1 주소로만 연결합니다. 다른 프로그램이 같은 주소를 사용하면 연결을 중단합니다.

기존처럼 WING 파일을 등록하고 월 비용과 옵션별 마진을 수정할 수 있습니다. 저장 후 **비공개 저장소 반영 완료**를 확인하면 휴대폰에서도 마지막 저장본을 볼 수 있습니다. 저장된 장부 보기는 기본 브라우저에서 열립니다.

- 전용 창이 직접 시작한 장부 서버는 창을 닫으면 함께 끝납니다. 자동 반영을 계속하려면 창을 최소화하세요. 이전부터 실행 중인 PC 장부 서버에 연결한 경우 그 서버는 계속 실행됩니다.
- 장부와 수집기 설정은 각각 기존 사용자 폴더에서 읽습니다. 장부 폴더는 `%LOCALAPPDATA%\CoupangLedgerPC`입니다. 프로그램 설치 폴더와 별개입니다.
- 바탕 화면의 바로가기만 복사하면 다른 PC에서는 열리지 않습니다. 기존 엑셀과 쿠팡 장부 수집기는 별도입니다.

## 12월 18일 사무실판 업데이트

[어제 자료 갱신과 Windows 준비](../docs/PC-YESTERDAY.md)를 참고하세요. prepare-update.ps1은 기존 실행기와 새 수집기를 별도 폴더에 구성합니다. 일반 빌드도 먼저 collector 폴더에서 Python 3.12로 `python -m pip install -r requirements-app.txt pyinstaller`와 `python build_exe.py`를 실행하세요. 로그인 자료 확인에는 Microsoft Edge가 필요합니다.

## Windows 빌드 및 확인

64비트 Windows, .NET Framework 4.8, WebView2 Runtime, Windows x64 Node.js 24를 사용합니다. `web`에서 `npm ci`를 먼저 실행합니다. Microsoft.Web.WebView2 1.0.4402.50의 NuGet 패키지를 ZIP으로 준비하고 저장소 최상위에서 PowerShell로 실행합니다. 빌드 단계가 ZIP 해시와 네이티브 로더 서명을 검사합니다.

```powershell
.\desktop\build.ps1 -SdkZip C:\temp\webview2-1.0.4402.50.zip
.\desktop\install.ps1 -Source .\desktop\build\app
```

빌드와 설치 시 실행 파일의 `--check` 모드가 WebView2 런타임과 임시 장부의 시작, 첫 화면, 종료를 확인합니다. 기존 폴더와 바로가기는 덮어쓰지 않습니다. 이 빌드는 현재 PC에서 쓰는 개인용입니다. 실행 파일만 이동하면 필요한 라이브러리를 찾지 못합니다.
