// 테스트용 .xlsx를 코드로 만들고, 화면과 같은 read-excel-file로 다시 읽는다.
import writeExcelFile from "write-excel-file/node";
import readXlsxFile from "read-excel-file/node";

export type FixtureCell = string | number | null | { value: string | number; rowSpan?: number; columnSpan?: number };

const cell = (value: FixtureCell) => value === null ? null : typeof value === "object" ? value : { value };

export async function xlsxBuffer(sheets: { sheet: string; rows: FixtureCell[][] }[]) {
  return writeExcelFile(sheets.map(({ sheet, rows }) => ({ sheet, data: rows.map((row) => row.map(cell)) }))).toBuffer();
}

/** 모든 시트를 [{ sheet, data }]로 읽는다(브라우저의 read-excel-file/browser와 같은 결과). */
export async function readSheets(buffer: Buffer) {
  return readXlsxFile(buffer);
}
