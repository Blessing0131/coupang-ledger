export type Entry = { day:string; channel:string; order:string; option:string; amount:number };
/** 같은 주문·옵션의 복수 환불도 금액별로 한 줄씩 소진한다. */
export function compareEntries(rows:Entry[], text:string, month:string) {
  const groups = new Map<string,number[]>();
  const key = (r:Entry)=>[r.day,r.channel,r.order,r.option].join(" · ");
  for (const row of rows) {
    const list = groups.get(key(row)) ?? [];
    list.push(row.amount);
    groups.set(key(row),list);
  }
  const differences:string[] = [];
  let absolute=0;
  for (const [i,line] of text.trim().split(/\r?\n/).entries()) {
    const parts=line.split("\t").map(x=>x.trim());
    const [day,channel,order,option,value]=parts;
    if (parts.length!==5 || !/^\d{4}-\d\d-\d\d$/.test(day) || !day.startsWith(month+"-") ||
      !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0,10)!==day ||
      !["판매자배송","로켓그로스","미분류"].includes(channel) || !/^\d{1,30}$/.test(order) ||
      !/^(\d{1,30}|DELIVERY)$/.test(option) || !/^-?\d+$/.test(value) || !Number.isSafeInteger(Number(value)))
      throw Error((i+1)+"행의 날짜·배송 방식·번호·금액을 확인해 주세요.");
    const amount=Number(value);
    const id=key({day,channel,order,option,amount});
    const list=groups.get(id);
    const index=list?.indexOf(amount) ?? -1;
    if (list && index>=0) list.splice(index,1);
    else {
      differences.push(id+" · Wing에만 "+amount+"원");
      absolute+=Math.abs(amount);
    }
  }
  for (const [id,list] of groups) for (const value of list) {
    differences.push(id+" · 장부에만 "+value+"원");
    absolute+=Math.abs(value);
  }
  return {differences,absolute};
}
