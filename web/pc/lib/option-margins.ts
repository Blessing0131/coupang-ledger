import type { Channel, RawCost } from "./ledger-core";

export const EXCHANGE_ALLOWANCE = 100;
export const PURCHASE_PAYMENT_FEE = 0.03;
export const SELLER_FEE_RATE = 0.11;
// 월 택배비를 따로 빼므로, 지정 마진에 이미 들어 있던 택배비는 적힌 금액만큼 되돌린다.
// 저장한 지정 마진 자체는 바꾸지 않는다.
export function sellerUnitMargin(unitMargin: number, includedParcelCost?: number) {
  return includedParcelCost !== undefined && includedParcelCost > 0 ? unitMargin + includedParcelCost : unitMargin;
}

export type OptionMarginPurchase = {
  date: string;
  components: { unitCny: number; exchangeRate: number }[];
  note?: string;
};

export type OptionMarginInput = {
  optionId: string;
  name: string;
  grade: string | null;
  channel: Channel;
  price: number | null;
  growthSellingCost: number | null;
  purchases: OptionMarginPurchase[];
  referenceUnitCny?: number;
  fixedUnitMargin?: number;
  includedParcelCost?: number;
};

const cents = (value: number) => Math.round(value * 100) / 100;

export function optionPurchaseAsOf(purchases: OptionMarginPurchase[], asOf = "") {
  return purchases.reduce<OptionMarginPurchase | undefined>((best, purchase) =>
    (!asOf || purchase.date <= asOf) && (!best || purchase.date > best.date) ? purchase : best, undefined);
}

export function calculateOptionMargin(option: OptionMarginInput, purchase: OptionMarginPurchase | undefined) {
  const components = purchase?.components ?? [];
  const unitCny = components.length ? components.reduce((sum, part) => sum + part.unitCny, 0) : null;
  const cost = components.length ? cents(components.reduce((sum, part) =>
    sum + part.unitCny * (part.exchangeRate + EXCHANGE_ALLOWANCE), 0) * (1 + PURCHASE_PAYMENT_FEE)) : null;
  const price = option.price;
  const sellingCost = price === null ? null : option.channel === "domestic"
    ? cents(price * SELLER_FEE_RATE) : option.growthSellingCost;
  const calculated = price !== null && price > 0 && cost !== null && sellingCost !== null
    ? cents(price - sellingCost - cost) : null;
  const margin = option.fixedUnitMargin === undefined ? calculated : cents(option.fixedUnitMargin);
  return { unitCny, cost, margin, marginRate: margin === null || price === null || price <= 0 ? null : margin / price * 100 };
}

export function optionReferenceCosts(options: OptionMarginInput[]): RawCost[] {
  return options.flatMap((option) => {
    const costs = new Map<string, number>();
    for (const purchase of option.purchases) {
      const cost = calculateOptionMargin(option, purchase).cost;
      if (!costs.has(purchase.date) && cost !== null && Number.isFinite(cost) && cost >= 0) {
        costs.set(purchase.date, Math.round(cost));
      }
    }
    return [...costs].map(([effective_from, unit_cost]) => ({ vendor_item_id: option.optionId, effective_from, unit_cost }));
  });
}
