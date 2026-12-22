export type Entry = { day:string; channel:string; order:string; option:string; amount:number };
type Group = Omit<Entry,"amount"> & {wing:number[]; ledger:number[]};

function plus(a:number,b:number) {
  if(!Number.isSafeInteger(a+b)) throw Error("금액 자릿수를 확인해 주세요.");
  return a+b;
}
const total=(values:number[])=>values.reduce(plus,0);

// Match one occurrence at a time. Don't pair remaining refunds by position or assume a correction.
export function compareEntries(rows:Entry[], text:string, month:string) {
  const groups=new Map<string,Group>();
  const add=(r:Entry,side:"wing"|"ledger")=>{
    const {day,channel,order,option,amount}=r;
    if(!Number.isSafeInteger(amount)||!day.startsWith(month+"-"))throw Error("장부의 거래 월과 원 단위 금액을 확인하세요.");
    const key=JSON.stringify([day,channel,order,option]);
    const group:Group=groups.get(key)??{day,channel,order,option,wing:[],ledger:[]};
    group[side].push(amount);
    groups.set(key,group);
  };
  for(const row of rows)add(row,"ledger");
  const lines=text.replace(/^\uFEFF/,"").replace(/[\r\n]+$/,"").split(/\r?\n/);
  for(const [i,line] of lines.entries()){
    const parts=line.split("\t").map(x=>x.trim());
    const [day,channel,order,option,value]=parts;
    if(parts.length!==5 || !/^\d{4}-\d\d-\d\d$/.test(day) || !day.startsWith(month+"-") ||
      !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0,10)!==day ||
      !["판매자배송","로켓그로스","미분류"].includes(channel) || !/^\d{1,30}$/.test(order) ||
      !/^(\d{1,30}|DELIVERY)$/.test(option) || !/^-?(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(value) ||
      !Number.isSafeInteger(Number(value.replaceAll(",",""))))
      throw Error((i+1)+"행의 날짜·배송 방식·번호·금액을 확인해 주세요.");
    add({day,channel,order,option,amount:Number(value.replaceAll(",",""))},"wing");
  }
  const differences:string[]=[];
  const issues:(Group & {reason:string;delta:number})[]=[];
  let absolute=0,outstanding=0,matched=0,wingTotal=0,ledgerTotal=0;
  for(const group of groups.values()){
    const {day,channel,order,option}=group;
    const id=[day,channel,order,option].join(" · ");
    const counts=new Map<number,number>();
    ledgerTotal=plus(ledgerTotal,total(group.ledger));
    wingTotal=plus(wingTotal,total(group.wing));
    for(const a of group.ledger)counts.set(a,(counts.get(a)??0)+1);
    const wing=group.wing.filter(a=>{
      const count=counts.get(a)??0;
      if(!count)return true;
      counts.set(a,count-1);
      matched++;return false;
    });
    const ledger=[...counts].flatMap(([a,n])=>Array<number>(n).fill(a));
    if(!wing.length&&!ledger.length)continue;
    for(const a of wing)differences.push(id+" · Wing에만 "+a+"원");
    for(const a of ledger)differences.push(id+" · 장부에만 "+a+"원");
    const delta=plus(total(wing),-total(ledger));
    const exposure=total([...wing,...ledger].map(Math.abs));
    const multiple=wing.length>1||ledger.length>1;
    absolute=plus(absolute,exposure);
    outstanding=plus(outstanding,multiple?exposure:Math.abs(delta));
    const reason=multiple?"복수 거래 · 원본 식별 필요":!wing.length?"장부에만 있음":!ledger.length?"Wing에만 있음":"금액 차이";
    issues.push({day,channel,order,option,wing,ledger,delta,reason});
  }
  issues.sort((a,b)=>a.day.localeCompare(b.day)||a.channel.localeCompare(b.channel));
  return {differences,absolute,issues,matched,outstanding,wingTotal,ledgerTotal,delta:plus(wingTotal,-ledgerTotal)};
}
