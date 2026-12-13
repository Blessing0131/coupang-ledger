"use client";

import { useState, type FormEvent } from "react";
import { latestCycleEnd, parseRgSettlement } from "@/lib/rg-settlement";
import { importRgSettlementLines, startRgUpload } from "./actions";

const CHUNK = 800;
const KIND = { fee: "판매 수수료 리포트", warehousing_shipping: "입출고비/배송비 리포트" } as const;

export default function RgSettlementForm() {
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const file = new FormData(event.currentTarget).get("report");
    if (!(file instanceof File) || !file.size || file.size > 30_000_000 || !/\.xlsx$/i.test(file.name)) {
      setMessage("30MB 이하의 엑셀(.xlsx) 파일을 선택해 주세요.");
      return;
    }
    setPending(true);
    setMessage("파일을 읽는 중…");
    try {
      const bytes = await file.arrayBuffer();
      const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
      const readXlsxFile = (await import("read-excel-file/browser")).default;
      const { kind, lines, skipped, skippedExamples, incompleteOptions } = parseRgSettlement(await readXlsxFile(bytes));
      const started = await startRgUpload({ report_kind: kind, cycle_end: latestCycleEnd(lines), file_hash: hash,
        file_name: file.name.slice(0, 200), expected_lines: lines.length, skipped_lines: skipped, incomplete_options: incompleteOptions });
      if (!started.ok) {
        setMessage(started.message);
        return;
      }
      for (let start = 0; start < lines.length; start += CHUNK) {
        setMessage(`${KIND[kind]} 저장 중… ${start.toLocaleString("ko-KR")} / ${lines.length.toLocaleString("ko-KR")}줄`);
        const result = await importRgSettlementLines(started.uploadId, lines.slice(start, start + CHUNK));
        if (!result.ok) {
          setMessage(start > 0 ? `${result.message} 일부만 저장됨: ${start.toLocaleString("ko-KR")}줄까지 저장됐어요. 같은 파일을 다시 올리면 처음부터 다시 저장해요.` : result.message);
          return;
        }
      }
      const unread = skipped ? ` 읽지 못한 줄 ${skipped.toLocaleString("ko-KR")}개(${skippedExamples.join(", ")}${skipped > skippedExamples.length ? " 등" : ""})는 빼고 저장했어요. 이 줄이 있던 옵션은 추천값을 만들지 않아요.` : "";
      setMessage(`${KIND[kind]} ${lines.length.toLocaleString("ko-KR")}줄을 저장했어요.${unread}`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "파일을 읽지 못했어요.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="panel entry-form" onSubmit={save}>
      <h2>정산 리포트 올리기</h2>
      <label>
        정산 리포트 엑셀
        <input name="report" type="file" accept=".xlsx" required />
      </label>
      <p className="panel-note">Wing → 정산 → 로켓그로스 정산현황 → 정산 리포트에서 받은 ‘판매 수수료 리포트’나 ‘입출고비/배송비 리포트’를 그대로 올리세요.
        종류는 자동으로 알아내요. 같은 파일을 다시 올려도 두 번 들어가지 않아요.</p>
      <button className="btn" type="submit" disabled={pending}>{pending ? "저장 중…" : "리포트 저장"}</button>
      {message && <p role="status">{message}</p>}
    </form>
  );
}
