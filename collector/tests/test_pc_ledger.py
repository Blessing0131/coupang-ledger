"""트레이에서 PC 장부 열기. 실제 실행 파일과 네트워크는 이용하지 않는다."""

import unittest
from pathlib import Path
from unittest.mock import patch

from ledger import pc_ledger


class OpenPcLedgerTest(unittest.TestCase):
    def setUp(self):
        self.conn = self.enterContext(patch.object(pc_ledger, "HTTPConnection")).return_value
        self.page = self.conn.getresponse.return_value
        self.page.status = 200
        self.page.headers.get_content_type.return_value = "text/html"
        self.page.read.return_value = "<title>쿠팡 장부 · PC</title>".encode()
        self.open = self.enterContext(patch.object(pc_ledger.webbrowser, "open", return_value=True))
        self.start = self.enterContext(patch.object(pc_ledger.os, "startfile", create=True))

    def test_running_pc_reuses_fixed_address_without_accessing_data(self):
        self.assertIsNone(pc_ledger.open_pc_ledger())
        self.conn.request.assert_called_once_with("GET", "/")
        self.open.assert_called_once_with("http://127.0.0.1:49273/")
        self.start.assert_not_called()

    def test_occupied_address_or_timeout_will_not_open_or_start(self):
        self.page.status = 302
        self.assertTrue(pc_ledger.open_pc_ledger())
        self.page.status = 200
        self.page.read.return_value = b"other app"
        self.assertTrue(pc_ledger.open_pc_ledger())
        self.conn.request.side_effect = TimeoutError()
        self.assertTrue(pc_ledger.open_pc_ledger())
        self.open.assert_not_called()
        self.start.assert_not_called()

    def test_source_launcher_when_server_stopped(self):
        self.conn.request.side_effect = ConnectionRefusedError()
        cmd = Path(__file__).resolve().parents[2] / "web" / "PC-Ledger.cmd"
        with patch.object(pc_ledger, "_source_launcher", return_value=cmd):
            self.assertIsNone(pc_ledger.open_pc_ledger())
        self.start.assert_called_once_with(str(cmd), cwd=str(cmd.parent))
        self.open.assert_not_called()

    def test_frozen_collector_never_runs_an_adjacent_script(self):
        self.conn.request.side_effect = ConnectionRefusedError()
        with patch.object(pc_ledger.paths, "is_frozen", return_value=True):
            self.assertIn("PC-Ledger.cmd", pc_ledger.open_pc_ledger())
        self.start.assert_not_called()
        self.open.assert_not_called()
