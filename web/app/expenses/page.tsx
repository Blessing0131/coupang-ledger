import Link from "next/link";
import { deleteExpense } from "@/app/actions";
import NoData from "@/components/NoData";
import PageHeader from "@/components/PageHeader";
import { getSnapshot, pickMonth, supabaseEnabled } from "@/lib/data";
import { monthLabel, shortDay, won } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import ExpenseForm from "./ExpenseForm";

export const dynamic = "force-dynamic";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };
type Expense = { id: number; expense_date: string; category: string; amount: number; memo: string | null };

async function loadExpenses(month: string): Promise<Expense[]> {
  const supabase = await createClient();
  const [y, m] = month.split("-").map(Number);
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
  const { data } = await supabase
    .from("expenses")
    .select("id,expense_date,category,amount,memo")
    .gte("expense_date", `${month}-01`)
    .lt("expense_date", next)
    .order("expense_date", { ascending: false });
  return (data ?? []) as Expense[];
}

export default async function ExpensesPage({ searchParams }: Props) {
  const snapshot = await getSnapshot();
  if (!snapshot) return <NoData />;
  const month = pickMonth(snapshot, (await searchParams).month);

  if (!supabaseEnabled()) {
    return (
      <main>
        <PageHeader snapshot={snapshot} title="비용" month={month} basePath="/expenses" />
        <p className="lead">비용 입력은 Supabase를 연결하면 쓸 수 있어요.</p>
      </main>
    );
  }

  const expenses = await loadExpenses(month);
  const total = expenses.reduce((sum, e) => sum + Number(e.amount), 0);
  const defaultDate = snapshot.today.startsWith(month) ? snapshot.today : `${month}-01`;

  return (
    <main>
      <PageHeader snapshot={snapshot} title="비용" month={month} basePath="/expenses" />
      <p className="lead">
        {monthLabel(month)} 비용 <strong>{won(total)}</strong>. 예상이익에서 빠져요.
      </p>

      <section className="panel" aria-labelledby="add-title">
        <h2 id="add-title">비용 추가</h2>
        <ExpenseForm defaultDate={defaultDate} />
      </section>

      <section className="panel" aria-labelledby="list-title">
        <h2 id="list-title">입력한 비용</h2>
        {expenses.length === 0 ? (
          <p className="panel-note">이 달에 입력한 비용이 없어요. 광고비나 택배비를 넣으면 이익이 더 정확해져요.</p>
        ) : (
          <ul className="ledger-list">
            {expenses.map((e) => (
              <li key={e.id}>
                <div>
                  <p className="ledger-date">
                    {e.category} · {won(Number(e.amount))}
                  </p>
                  <p className="ledger-sub">
                    {shortDay(e.expense_date)}
                    {e.memo ? ` · ${e.memo}` : ""}
                  </p>
                </div>
                <form action={deleteExpense}>
                  <input type="hidden" name="id" value={e.id} />
                  <button type="submit" className="link-button danger" aria-label={`${e.category} ${won(Number(e.amount))} 삭제`}>
                    삭제
                  </button>
                </form>
              </li>
            ))}
          </ul>
        )}
      </section>
      <Link href={`/daily?month=${month}`} className="more">
        일별 장부로 돌아가기
      </Link>
    </main>
  );
}
