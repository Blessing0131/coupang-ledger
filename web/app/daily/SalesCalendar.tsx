import Link from "next/link";
import { dailySales, mondayCalendarWeeks, salesMetrics, salesPeriod, shortAmount, visibleWeeks, type SalesDay } from "@/lib/daily-sales";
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
  { key: "afterAdvertising", label: "쿠팡 광고비 뺀 마진", row: "margin-final" },
] as const;

/** 매출은 출처(주문 기준)로, 마진은 잠정으로 표시한다. 일부 = 빠진 자료가 있음 */
const flagText = (tentative: boolean | undefined, partial: boolean | undefined, revenue = false) =>
  [tentative && (revenue ? "주문 기준" : "잠정"), partial && "일부"].filter(Boolean).join("·");

function Amount({ value, missing, partial, tentative, empty = "—", revenue = false }: {
  value: number | null; missing: string; partial?: boolean; tentative?: boolean; empty?: string; revenue?: boolean;
}) {
  if (value === null) return <span className="calendar-no-data" aria-label={missing} title={missing}>{empty}</span>;
  const flags = flagText(tentative, partial, revenue);
  return <span className={value < 0 ? "loss" : undefined}>
    {value.toLocaleString("ko-KR")}
    {flags && <small className="calendar-partial">{flags}</small>}
  </span>;
}

function marginMissing(day: CalendarMargin | undefined, key: "margin" | "afterAdvertising") {
  if (!day?.hasSales) return { missing: "매출 자료 없음", empty: "—" };
  if (day.noItems) return { missing: "상품별 판매 파일이 있어야 마진을 계산해요", empty: "—" };
  if (day.margin === null) return { missing: `원가·비용 입력 필요 ${day.pendingCount}개`, empty: "입력 필요" };
  return { missing: key === "afterAdvertising" ? "광고비 자료 없음" : "자료 없음", empty: "—" };
}

/** 휴대폰 칸의 짧은 금액. 모르면 —, 원가·비용 입력이 필요하면 ? */
function Short({ value, mark, className, pending = false }: { value: number | null; mark?: boolean; className: string; pending?: boolean }) {
  if (value === null) return <span className={`${className} none`}>{pending ? "?" : "—"}</span>;
  return <span className={value < 0 ? `${className} loss` : className}>{shortAmount(value)}{mark && <sup>*</sup>}</span>;
}

export default function SalesCalendar({ month, days, selected, today, orders, margins, vat = "in", query = "" }: {
  month: string; days: SalesDay[]; selected: string; today: string; orders: DailyOrderPreviews;
  margins: Record<string, CalendarMargin>; vat?: VatView; query?: string;
}) {
  const shown = (value: number | null) => (value === null ? null : vatAmount(value, vat));
  // 이번 달이면 오늘 뒤의 빈 주는 그리지 않는다
  const weeks = visibleWeeks(mondayCalendarWeeks(month, days), today).map((week) => {
    const reports = week.flatMap((day) => day ? [day.report ?? { date: day.date, wingSales: null, advertisingSpend: null }] : []);
    return {
      week,
      totals: salesPeriod(reports, today, orders),
      marginTotals: marginPeriod(week.flatMap((day) => day && day.date <= today && margins[day.date] ? [margins[day.date]] : [])),
    };
  });
  const href = (date: string) => `/daily?month=${month}&day=${date}${query}#daily-items`;

  return <>
    {/* 넓은 화면: 항목 × 요일 표 + 주차 합계 열 */}
    <div className="calendar-scroll ledger-calendar-scroll calendar-wide" role="region" aria-label="일별 판매·광고 달력" tabIndex={0}>
      <table className="ledger-calendar sales-calendar">
        <caption>금액 단위 원{vat === "ex" ? " · 부가세 제외(÷1.1)" : " · 부가세 포함"}</caption>
        <thead><tr>
          <th scope="col">항목</th>
          {weekdays.map((day) => <th key={day} scope="col">{day}</th>)}
          <th scope="col">주차 합계</th>
        </tr></thead>
        {weeks.map(({ week, totals, marginTotals }, index) => <tbody key={index}>
          <tr className="calendar-dates">
            <th scope="row">날짜</th>
            {week.map((day, column) => <td key={column} className={day?.date === selected ? "calendar-selected" : undefined}>
              {day && (day.report && day.date <= today
                ? <Link href={href(day.date)} prefetch={false}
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
                  partial={key !== "advertising" && sales.waiting.length > 0} revenue={key === "revenue"}
                  missing={key === "advertising" ? "광고비 자료 없음" : `${label} 자료 없음`} />}
              </td>;
            })}
            <td className="calendar-week-total"><Amount value={shown(totals[key].amount)} partial={totals[key].partial}
              tentative={totals[key].tentative} revenue={key === "revenue"} missing="자료 없음" /></td>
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
        </tbody>)}
      </table>
    </div>

    {/* 휴대폰: 7칸 달력(가로로 밀지 않아도 일요일까지 보임). 칸 전체를 누르면 그날 상세. 주차 합계는 주 아래 한 줄 */}
    <div className="calendar-compact" role="region" aria-label="일별 판매·광고 달력">
      <p className="calendar-compact-legend">
        <span className="c-rev">매출</span> · <span className="c-ad">광고비</span> · <span className="c-margin">쿠팡 광고비 뺀 마진</span>
        <small>만 = 10,000원{vat === "ex" ? " · 부가세 제외(÷1.1)" : ""} · * 주문 기준·일부 · ? 원가·비용 입력 필요 · 정확한 금액은 날짜를 누르면 보여요</small>
      </p>
      <div className="calendar-compact-grid">
        {weekdays.map((day) => <span key={day} className="calendar-compact-weekday">{day}</span>)}
        {weeks.map(({ week, totals, marginTotals }, index) => [
          ...week.map((day, column) => {
            if (!day) return <span key={`${index}-${column}`} className="calendar-compact-cell empty" aria-hidden />;
            const future = day.date > today;
            const sales = dailySales(day.report, orders[day.date]);
            const m = margins[day.date];
            const label = `${dayLabel(day.date)}`;
            const content = <>
              <span className="c-day">{day.dayNumber}</span>
              {!future && <>
                <Short className="c-rev" value={shown(sales.revenue)} mark={sales.tentative || sales.waiting.length > 0} />
                <Short className="c-ad" value={shown(sales.advertising)} />
                <Short className="c-margin" value={m?.afterAdvertising ?? null} mark={m?.tentative || m?.partial}
                  pending={Boolean(m?.hasSales && !m.noItems && m.margin === null)} />
              </>}
            </>;
            const cls = `calendar-compact-cell${day.date === selected ? " selected" : ""}${future ? " future" : ""}`;
            return future || !day.report
              ? <span key={day.date} className={cls}>{content}</span>
              : <Link key={day.date} href={href(day.date)} prefetch={false} className={cls}
                aria-label={`${label} 판매 상품 보기`} aria-current={day.date === selected ? "date" : undefined}>{content}</Link>;
          }),
          <p key={`total-${index}`} className="calendar-compact-total">
            <b>{index + 1}주차</b>
            <span>매출 {totals.revenue.amount === null ? "—" : shown(totals.revenue.amount)!.toLocaleString("ko-KR")}</span>
            <span className="c-ad">광고비 {totals.advertising.amount === null ? "—" : shown(totals.advertising.amount)!.toLocaleString("ko-KR")}</span>
            <span className="c-margin">판매 마진 {marginTotals.margin.amount === null ? "—" : marginTotals.margin.amount.toLocaleString("ko-KR")}</span>
            <span className="c-margin">쿠팡 광고비 뺀 마진 {marginTotals.afterAdvertising.amount === null ? "—" : marginTotals.afterAdvertising.amount.toLocaleString("ko-KR")}
              {(marginTotals.afterAdvertising.partial || marginTotals.afterAdvertising.tentative) && "*"}</span>
          </p>,
        ])}
      </div>
    </div>
  </>;
}
