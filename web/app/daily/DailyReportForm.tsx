"use client";

import { useEffect, useState, type FormEvent } from "react";
import { delimitedReport, parseDailyReport, reportChunks, savedReportMessage, usedFileNameDay, type DailyReportSource } from "@/lib/daily-reports";
import { dayLabel } from "@/lib/format";
import { importDailyReport } from "./actions";

export default function DailyReportForm() {
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  const [open, setOpen] = useState(false);

  // 알림의 '파일 올리기'로 들어오면 펼쳐서 보여 준다.
  useEffect(() => {
    const openFromLink = () => { if (window.location.hash === "#daily-upload") setOpen(true); };
    openFromLink();
    window.addEventListener("hashchange", openFromLink);
    return () => window.removeEventListener("hashchange", openFromLink);
  }, []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const source = String(form.get("source")) as DailyReportSource;
    const file = form.get("report");
    if (!(file instanceof File) || !file.size || file.size > 12_000_000) {
      setMessage("12MB 이하의 자료 파일을 선택해 주세요.");
      return;
    }
    setPending(true);
    setMessage("");
    try {
      const rows = /\.xlsx$/i.test(file.name)
        ? await (await import("read-excel-file/browser")).readSheet(file, 1)
        : await file.arrayBuffer().then((bytes) => {
          try { return delimitedReport(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
          catch (error) {
            if (!(error instanceof TypeError)) throw error;
            return delimitedReport(new TextDecoder("euc-kr").decode(bytes));
          }
        });
      const rangeStart = String(form.get("rangeStart") ?? "");
      const reports = parseDailyReport(rows, source, rangeStart, file.name);
      // 상세 광고 보고서는 클 수 있어 나눠 보낸다(서버 한도 안에서).
      const chunks = reportChunks(reports);
      for (const [index, chunk] of chunks.entries()) {
        if (chunks.length > 1) setMessage(`저장 중… ${index + 1} / ${chunks.length}`);
        const result = await importDailyReport(chunk);
        if (!result.ok) {
          setMessage(index > 0 ? `${result.message} (앞부분은 저장됐어요. 같은 파일을 다시 올리면 덮어써요.)` : result.message);
          return;
        }
      }
      setMessage(savedReportMessage(reports, dayLabel, usedFileNameDay(rows, source, rangeStart, file.name)));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "자료 파일을 읽지 못했습니다.");
    } finally {
      setPending(false);
    }
  }

  return (
    <details id="daily-upload" className="panel" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Wing 매출·광고센터 자료 올리기</summary>
      <form className="entry-form" onSubmit={save}>
        <label>
          자료 종류
          <select name="source" required>
            <option value="wing_products">Wing 상품별 판매 엑셀 (전체 판매방식)</option>
            <option value="wing_seller">Wing 상품별 판매 엑셀 (판매자배송만)</option>
            <option value="wing_growth">Wing 상품별 판매 엑셀 (로켓그로스만)</option>
            <option value="ads_growth">광고센터 광고비 (일별 광고 보고서 또는 화면 CSV)</option>
          </select>
        </label>
        <label>
          자료 파일
          <input name="report" type="file" accept=".xlsx,.csv,.tsv" required />
        </label>
        <label>
          조회일 (파일에 날짜가 없고 파일 이름에도 날짜가 없을 때)
          <input name="rangeStart" type="date" />
        </label>
        <p className="panel-note">Wing에서 하루를 조회하고 같은 판매방식의 자료 종류를 선택하세요. 파일 이름에 날짜가 하나 있으면 그 날짜로 저장해요.
          광고비는 광고센터 보고서(기간 구분 ‘일별’)를 그대로 올리면 날짜별 합계와 광고한 상품별 광고비가 함께 저장돼요.</p>
        <button className="btn" type="submit" disabled={pending}>{pending ? "확인 중…" : "자료 저장"}</button>
        {message && <p role="status">{message}</p>}
      </form>
    </details>
  );
}
