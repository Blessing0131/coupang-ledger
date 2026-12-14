"use client";

import { useEffect, useState, type FormEvent } from "react";
import { delimitedReport, parseDailyReport, reportChunks, usedFileNameDay, type DailyReportSource } from "@/lib/daily-reports";
import { uploadSavedMessage } from "@/lib/daily-sales";
import { dayLabel } from "@/lib/format";
import { importDailyReport } from "./actions";

export default function DailyReportForm() {
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  const [open, setOpen] = useState(false);

  // 알림의 '파일 올리기'로 들어오면 펼쳐서 보여 준다. 이미 /daily 에 있을 때 같은 주소(#daily-upload)를 다시 눌러도
  // hashchange 가 생기지 않으므로 그 링크 누르기와 뒤로 가기(popstate)도 본다.
  useEffect(() => {
    const show = () => {
      setOpen(true);
      requestAnimationFrame(() => document.getElementById("daily-upload")?.scrollIntoView({ block: "start" }));
    };
    const openFromLink = () => { if (window.location.hash === "#daily-upload") show(); };
    const onClick = (event: MouseEvent) => {
      const link = (event.target as Element | null)?.closest?.("a[href]");
      if (!link) return;
      const url = new URL((link as HTMLAnchorElement).href, window.location.href);
      if (url.hash === "#daily-upload" && url.pathname === window.location.pathname) show();
    };
    openFromLink();
    window.addEventListener("hashchange", openFromLink);
    window.addEventListener("popstate", openFromLink);
    document.addEventListener("click", onClick);
    return () => {
      window.removeEventListener("hashchange", openFromLink);
      window.removeEventListener("popstate", openFromLink);
      document.removeEventListener("click", onClick);
    };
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
      setMessage(uploadSavedMessage(reports, dayLabel, usedFileNameDay(rows, source, rangeStart, file.name)));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "자료 파일을 읽지 못했습니다.");
    } finally {
      setPending(false);
    }
  }

  return (
    <details id="daily-upload" className="panel" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Wing 매출·광고센터 자료 올리기</summary>
      <form className="entry-form upload-form" onSubmit={save}>
        <label>
          자료 종류
          <select name="source" required>
            <option value="wing_products">Wing 판매 엑셀 (전체)</option>
            <option value="wing_seller">Wing 판매 엑셀 (판매자배송만)</option>
            <option value="wing_growth">Wing 판매 엑셀 (로켓그로스만)</option>
            <option value="ads_growth">광고센터 광고비 (보고서·CSV)</option>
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
        <button className="btn primary-button" type="submit" disabled={pending}>{pending ? "확인 중…" : "자료 저장"}</button>
        {message && <p role="status">{message}</p>}
      </form>
    </details>
  );
}
