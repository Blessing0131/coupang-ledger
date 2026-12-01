"""쿠팡 판매 장부 수집기.

표준 라이브러리만 쓴다. 판매자 PC에 Python만 있으면 돌아가고,
나중에 실행 파일 하나로 묶기도 쉽다.
"""

__version__ = "0.1.0"

try:   # exe 로 만들 때 build_exe.py 가 커밋 번호를 적어 둔다
    from ._build_info import BUILD
except ImportError:
    BUILD = "소스 실행"
