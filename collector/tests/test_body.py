import gzip

from ledger.coupang_client import classify_http_error, read_body


def test_gzip_body_is_unpacked():
    raw = gzip.compress('{"code":"ERROR","message":"Your ip address 1.2.3.4 is not allowed"}'.encode())
    text = read_body(raw, {"Content-Encoding": "gzip"})
    assert "not allowed" in text


def test_gzip_magic_without_header():
    raw = gzip.compress("허용되지 않은 IP".encode())
    assert read_body(raw, {}) == "허용되지 않은 IP"


def test_binary_body_is_not_printed():
    text = read_body(bytes(range(256)) * 2, {})
    assert text.startswith("(")


def test_auth_error_message_is_readable():
    raw = gzip.compress(b'{"message":"Invalid signature"}')
    err = classify_http_error(403, read_body(raw, None), None)
    assert "Invalid signature" in str(err)
