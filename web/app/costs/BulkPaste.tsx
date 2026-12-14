"use client";

import { useActionState, useMemo, useState } from "react";
import { ALL_PERIODS, BULK_COLUMNS, BULK_STATUS_NAMES, laterRecordCount, parseBulkCosts, type UnitCostRow } from "@/lib/bulk-costs";
import type { CostRule } from "@/lib/selling-costs";
import { saveBulkCosts, type BulkState } from "./actions";

const num = (value: number | null, unit: string) => value === null ? "—" : `${value.toLocaleString("ko-KR")}${unit}`;

/** 엑셀에서 복사한 여러 옵션의 판매비용·원가를 한 번에 넣는다. 붙여 넣으면 바로 확인표가 나오고, 확인 후 저장한다. */
export default function BulkPaste({ knownIds, today, rules, costs }: {
  knownIds: string[]; today: string; rules: CostRule[]; costs: UnitCostRow[];
}) {
  const [text, setText] = useState("");
  const [scope, setScope] = useState("all");
  const [vatExcluded, setVatExcluded] = useState(true);
  const [state, action, pending] = useActionState<BulkState, FormData>(saveBulkCosts, null);
  const parsed = useMemo(() => parseBulkCosts(text, knownIds), [text, knownIds]);
  const count = (status: string) => parsed.rows.filter((r) => r.status === status).length;
  const found = count("found");
  const later = parsed.rows.map((row) => scope === "all" ? laterRecordCount(row, rules, costs, ALL_PERIODS, today, vatExcluded) : 0);
  const laterTotal = later.reduce((sum, n) => sum + n, 0);

  return (
    <form action={action} className="entry-form bulk-paste">
      <p className="panel-note">
        엑셀에서 <strong>{BULK_COLUMNS.join(" · ")}</strong> 순서의 칸을 골라 복사(Ctrl+C)한 뒤 아래에 붙여 넣으세요(Ctrl+V).
        빈칸은 지금 값을 그대로 둬요. &apos;모든 기간&apos;을 고르면 넣은 칸은 모든 날짜에 적용돼요. 맨 위 제목 줄은 있어도 괜찮아요.
      </p>
      <label>
        붙여 넣을 곳
        <textarea name="text" rows={6} value={text} onChange={(e) => setText(e.target.value)}
          placeholder={"예)\n12345678901\t10.8\t2600\t300\t7200\n12345678902\t\t3100\t\t"} spellCheck={false} />
      </label>

      {parsed.rows.length > 0 && <>
        <p className={found === parsed.rows.length ? "costs-summary" : "costs-summary warn"} role="status">
          {parsed.rows.length}줄 · 찾음 {found} · 모르는 옵션 {count("unknown")} · 값 오류 {count("invalid")}
          {parsed.tooMany && " · 500줄이 넘어요. 나눠서 넣어 주세요."}
        </p>
        <div className="stock-table-wrap card-rows-wrap">
          <table className="stock-table bulk-table card-rows">
            <thead><tr><th>옵션ID</th><th>줄</th><th>상태</th><th>수수료율</th><th>개당 배송·물류비</th><th>포장비</th><th>원가</th></tr></thead>
            <tbody>{parsed.rows.map((row, index) => (
              <tr key={row.line} className={`bulk-${row.status}`}>
                <th scope="row">{row.vendorItemId || "(빈칸)"}</th>
                <td data-label="줄"><span>{row.line}번째</span></td>
                <td data-label="상태" className="bulk-status"><span>{BULK_STATUS_NAMES[row.status]}{row.problem && <small>{row.problem}</small>}
                  {later[index] > 0 && <small>이후 기록 {later[index]}개도 함께 바뀌어요</small>}</span></td>
                <td data-label="수수료율"><span>{num(row.feePct, "%")}</span></td>
                <td data-label="개당 배송·물류비"><span>{num(row.logisticsWon, "원")}</span></td>
                <td data-label="포장비"><span>{num(row.packingWon, "원")}</span></td>
                <td data-label="원가"><span>{num(row.unitCost, "원")}</span></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
        {laterTotal > 0 && <p className="panel-note" role="status">
          &apos;모든 기간&apos;으로 저장하면 날짜를 정해 넣어 둔 이후 기록 {laterTotal}개도 붙여 넣은 칸의 값으로 함께 바뀌어요(빈칸은 그대로).
        </p>}
        {count("unknown") > 0 && <p className="panel-note">모르는 옵션은 저장하지 않아요. 옵션 ID가 맞는지, 쿠팡에서 팔린 적이 있는지 확인해 주세요.</p>}
      </>}

      <label className="check-label">
        <input type="checkbox" name="vatExcluded" checked={vatExcluded} onChange={(e) => setVatExcluded(e.target.checked)} />
        배송·물류비는 부가세 별도 금액이에요 (쿠팡 Wing 비용 표기는 보통 부가세 별도)
      </label>
      <fieldset className="cost-scope">
        <legend>적용 시작일</legend>
        <label>
          <input type="radio" name="scope" value="all" checked={scope === "all"} onChange={() => setScope("all")} />
          모든 기간
        </label>
        <label>
          <input type="radio" name="scope" value="from" checked={scope === "from"} onChange={() => setScope("from")} />
          이날부터
        </label>
        {scope === "from" && <input type="date" name="from" defaultValue={today} required />}
      </fieldset>
      <button className="btn" type="submit" disabled={pending || found === 0 || parsed.tooMany}>
        {pending ? "저장 중…" : found ? `찾은 ${found}개 옵션 저장` : "저장할 줄이 없어요"}
      </button>
      <p className={state ? (state.ok ? "form-ok" : "form-error") : "sr-only"} role="status">{state?.message ?? ""}</p>
    </form>
  );
}
