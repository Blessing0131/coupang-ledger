/**
 * 개발자 검토 모드(npm run demo)의 서버 쪽 입구.
 *
 * 운영 빌드에서는 next.config.ts 가 이 파일 대신 runtime-off.ts 를 쓰게 하므로 PGlite가 Cloudflare 빌드에 들어가지 않는다.
 * 데이터베이스는 서버 프로세스 하나에 하나(메모리). 서버를 끄거나 '처음으로'를 누르면 처음 상태로 돌아간다.
 */
import { createDemoDb, DEMO_USER, type DemoDb } from "./db.ts";
import { createFakeSupabase, type FakeSupabase, type SqlDb } from "./pg-client.ts";
import { adsDailySample, adsReportSample, namhaeExcelSample, rgFeeSample, rgLogisticsSample, toCsv, wingSample, xlsxSheets, type SampleKind,
  type SampleSheet } from "./sample-files.ts";
import { demoWorld, type DemoPlan } from "./seed.ts";

const todayKst = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);

type Holder = { db: Promise<DemoDb> };
const holder = globalThis as typeof globalThis & { __ledgerDemo?: Holder };

function database(): Promise<DemoDb> {
  if (!holder.__ledgerDemo) {
    const db = createDemoDb(todayKst());
    holder.__ledgerDemo = { db };
    db.catch(() => { holder.__ledgerDemo = undefined; });
  }
  return holder.__ledgerDemo.db;
}

export async function demoClient(): Promise<FakeSupabase> {
  const db = await database();
  return createFakeSupabase(db.pg as unknown as SqlDb, DEMO_USER);
}

/** 데모 데이터를 처음 상태로. 입력·업로드한 것은 모두 사라진다. */
export async function resetDemo(): Promise<void> {
  const old = holder.__ledgerDemo;
  holder.__ledgerDemo = undefined;
  await database();
  if (old) await old.db.then((db) => db.pg.close()).catch(() => undefined);
}

export type DemoStatus = { today: string; createdAt: string; sqlFiles: string[]; plan: DemoPlan };

export async function demoStatus(): Promise<DemoStatus> {
  const { today, createdAt, sqlFiles, plan } = await database();
  return { today, createdAt, sqlFiles, plan };
}

export type SampleFile = { fileName: string; contentType: string; body: Uint8Array };

/** 샘플 업로드 파일. day 는 Wing 파일의 날짜. */
export async function demoSample(kind: SampleKind, day?: string): Promise<SampleFile | null> {
  const { today } = await database();
  let sheet: SampleSheet;
  if (kind === "ads_daily") sheet = adsDailySample(today);
  else if (kind === "ads_report") sheet = adsReportSample(today);
  else if (kind === "rg_fee") sheet = rgFeeSample(demoWorld(today));
  else if (kind === "rg_logistics") sheet = rgLogisticsSample(demoWorld(today));
  else if (kind === "namhae_excel") sheet = namhaeExcelSample(today);
  else {
    if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day) || day >= today) return null;
    sheet = wingSample(demoWorld(today), day, kind === "wing_seller" ? "seller" : kind === "wing_growth" ? "growth" : undefined);
  }
  if (sheet.format === "csv") {
    return { fileName: sheet.fileName, contentType: "text/csv; charset=utf-8", body: new TextEncoder().encode(toCsv(sheet.rows)) };
  }
  const { default: writeXlsxFile } = await import("write-excel-file/node");
  const buffer = await (sheet.sheets ? writeXlsxFile(xlsxSheets(sheet)) : writeXlsxFile(sheet.rows, { stickyRowsCount: 1 })).toBuffer();
  return { fileName: sheet.fileName, contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", body: new Uint8Array(buffer) };
}
