"""동시 실행 막기와 로그 파일 테스트."""

from __future__ import annotations

import os
import sys
import tempfile
import time
import unittest
from pathlib import Path

from ledger.runlock import STALE_SECONDS, AlreadyRunning, RunLock, redirect_output_to_log


class RunLockTest(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.lock = self.dir / "ledger.lock"

    def test_second_run_is_skipped_while_first_runs(self):
        with RunLock(self.lock):
            with self.assertRaises(AlreadyRunning):
                with RunLock(self.lock):
                    pass
        self.assertFalse(self.lock.exists(), "끝나면 잠금을 지운다")

    def test_stale_lock_from_crash_is_ignored(self):
        self.lock.write_text("999999")
        old = time.time() - STALE_SECONDS - 60
        os.utime(self.lock, (old, old))
        with RunLock(self.lock):
            self.assertEqual(self.lock.read_text(), str(os.getpid()))

    def test_lock_released_even_on_error(self):
        with self.assertRaises(ValueError):
            with RunLock(self.lock):
                raise ValueError("수집 중 오류")
        self.assertFalse(self.lock.exists())


class LogFileTest(unittest.TestCase):
    def test_output_goes_to_log_and_rotates(self):
        log = Path(tempfile.mkdtemp()) / "logs" / "collector.log"
        saved = sys.stdout, sys.stderr
        try:
            redirect_output_to_log(log)
            print("수집 완료")
            sys.stdout.flush()
        finally:
            sys.stdout.close()
            sys.stdout, sys.stderr = saved
        self.assertIn("수집 완료", log.read_text(encoding="utf-8"))

        log.write_text("x" * 1_100_000, encoding="utf-8")
        try:
            redirect_output_to_log(log)
        finally:
            sys.stdout.close()
            sys.stdout, sys.stderr = saved
        self.assertTrue(log.with_suffix(".log.1").exists(), "1MB가 넘으면 이전 로그를 밀어 둔다")
        self.assertLess(log.stat().st_size, 1000)


if __name__ == "__main__":
    unittest.main()
