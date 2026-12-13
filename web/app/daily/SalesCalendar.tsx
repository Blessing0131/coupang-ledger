import Link from "next/link";
import { dailySales, mondayCalendarWeeks, salesMetrics, salesPeriod, type SalesDay } from "@/lib/daily-sales";
import { dayLabel } from "@/lib/format";
import type { DailyOrderPreviews } from "@/lib/daily-reports";
import { marginPeriod, vatAmount, type VatView } from "@/lib/margin";

const weekdays = ["월", "화", "수", "목", "금", "토", "일"];

/** 달력 칸에 쓰는 하루 마진 요약(page.tsx 에서 한 번 계산) */
export type CalendarMargin = {
  margin: number | null;
  afterAdvertising: number | null;
  partial: boolean;
  tentative: boolean;
  pendingCount: number;
  noItems: boolean;
  hasSales: boolean;
  advertising: number | null;
};

const marginRows = [
  { key: "margin", label: "판매 마진", row: "margin" },
  { key: "afterAdvertising", label: "광고비 뺀 마진", row: "margin-final" },
] as const;

function Amount({ value, missing, partial, tentative, empty = "—" }: {
  value: number | null; missing: string; partial?: boolean; tentative?: boolean; empty?: string;
}) {
  if (value === null) return <span className="calendar-no-data" aria-label={missing} title={missing}>{empty}</span>;
  return <span className={value < 0 ? "loss" : undefined}>
    {value.toLocaleString("ko-KR")}
    {(partial || tentative) && <small className="calendar-partial">{[tentative && "잠정", partial && "일부"].filter(Boolean).join("·")}</small>}
  </span>;
}

function marginMissing(day: CalendarMargin | undefined, key: "margin" | "afterAdvertising") {
  if (!day?.hasSales) return { missing: "매출 자료 없음", empty: "—" };
  if (day.noItems) return { missing: "상품별 판매 파일이 있어야 마진을 계산해요", empty: "—" };
  if (day.margin === null) return { missing: `마진 계산 대기 ${day.pendingCount}개`, empty: "대기" };
  return { missing: key === "afterAdvertising" ? "광고비 자료 없음" : "자료 없음", empty: "—" };
}

export default function SalesCalendar({ month, days, selected, today, orders, margins, vat = "in", query = "" }: {
  month: string; days: SalesDay[]; selected: string; today: string; orders: DailyOrderPreviews;
  margins: Record<string, CalendarMargin>; vat?: VatView; query?: string;
}) {
  const shown = (value: number | null) => (value === null ? null : vatAmount(value, vat));
  return (
    <div className="calendar-scroll ledger-calendar-scroll" role="region" aria-label="일별 판매·광고 달력" tabIndex={0}>
      <table className="ledger-calendar sales-calendar">
        <caption>금액 단위 원{vat === "ex" ? " · 부가세 제외(÷1.1)" : " · 부가세 포함"}</caption>
        <thead><tr>
          <th scope="col">항목</th>
          {weekdays.map((day) => <th key={day} scope="col">{day}</th>)}
          <th scope="col">주차 합계</th>
        </tr></thead>
        {mondayCalendarWeeks(month, days).map((week, index) => {
          const reports = week.flatMap((day) => day ? [day.report ?? { date: day.date, wingSales: null, advertisingSpend: null }] : []);
          const totals = salesPeriod(reports, today, orders);
          const marginTotals = marginPeriod(week.flatMap((day) => day && day.date <= today && margins[day.date] ? [margins[day.date]] : []));
          return <tbody key={index}>
            <tr className="calendar-dates">
              <th scope="row">날짜</th>
              {week.map((day, column) => <td key={column} className={day?.date === selected ? "calendar-selected" : undefined}>
                {day && (day.report && day.date <= today
                  ? <Link href={`/daily?month=${month}&day=${day.date}${query}#daily-items`} prefetch={false}
                    aria-label={`${dayLabel(day.date)} 판매 상품 보기`} aria-current={day.date === selected ? "date" : undefined}>{day.dayNumber}일</Link>
                  : `${day.dayNumber}일`)}
              </td>)}
              <td className="calendar-week-total">{index + 1}주차</td>
            </tr>
            {salesMetrics.map(({ key, label, row }) => <tr key={key} className={`calendar-${row}-row`}>
              <th scope="row">{label}</th>
              {week.map((day, column) => {
                const sales = dailySales(day?.report, day ? orders[day.date] : undefined);
                return <td key={column} className={day?.date === selected ? "calendar-selected" : undefined}>
                  {day && day.date <= today && <Amount value={shown(sales[key])} tentative={key !== "advertising" && sales.tentative}
                    partial={key !== "advertising" && sales.waiting.length > 0}
                    missing={key === "advertising" ? "광고비 자료 없음" : `${label} 자료 없음`} />}
                </td>;
              })}
              <td className="calendar-week-total"><Amount value={shown(totals[key].amount)} partial={totals[key].partial}
                tentative={totals[key].tentative} missing="자료 없음" /></td>
            </tr>)}
            {marginRows.map(({ key, label, row }) => <tr key={key} className={`calendar-${row}-row`}>
              <th scope="row">{label}</th>
              {week.map((day, column) => {
                const m = day ? margins[day.date] : undefined;
                return <td key={column} className={day?.date === selected ? "calendar-selected" : undefined}>
                  {day && day.date <= today && <Amount value={m?.[key] ?? null} partial={m?.partial} tentative={m?.tentative}
                    {...marginMissing(m, key)} />}
                </td>;
              })}
              <td className="calendar-week-total"><Amount value={marginTotals[key].amount} partial={marginTotals[key].partial}
                tentative={marginTotals[key].tentative} missing="자료 없음" /></td>
            </tr>)}
          </tbody>;
        })}
      </table>
    </div>
  );
}
