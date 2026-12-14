/**
 * 개발자 검토용 샘플 업로드 파일을 web/demo/samples/ 에 만든다(npm run demo:samples).
 * 화면의 /lab/dev 에서도 같은 파일을 내려받을 수 있다. 열 이름은 demo/sample-files.ts 한 곳에 있다.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import writeXlsxFile from "write-excel-file/node";
import { adsDailySample, adsReportSample, namhaeExcelSample, rgFeeSample, rgLogisticsSample, toCsv, wingSample, xlsxSheets, type SampleSheet } from "./sample-files.ts";
import { demoPlan, demoWorld } from "./seed.ts";

const today = process.argv[2] ?? new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
const out = path.join(import.meta.dirname, "samples");
mkdirSync(out, { recursive: true });

const world = demoWorld(today);
const plan = demoPlan(today);
const sheets: SampleSheet[] = [
  ...plan.missingWingDays.map((day) => wingSample(world, day)),
  wingSample(world, plan.missingWingDays[0], "seller"),
  wingSample(world, plan.missingWingDays[0], "growth"),
  wingSample(world, plan.sellerOnlyDay, "growth"),
  adsDailySample(today),
  adsReportSample(today),
  rgFeeSample(world),
  rgLogisticsSample(world),
  namhaeExcelSample(today),
];
for (const sheet of sheets) {
  const file = path.join(out, sheet.fileName);
  if (sheet.format === "csv") writeFileSync(file, toCsv(sheet.rows));
  else if (sheet.sheets) await writeXlsxFile(xlsxSheets(sheet)).toFile(file);
  else await writeXlsxFile(sheet.rows, { stickyRowsCount: 1 }).toFile(file);
  console.log(file);
}
