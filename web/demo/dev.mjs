// npm run demo: 개발자 검토 모드로 장부 화면을 켠다(쿠팡 키·Supabase 없이 가짜 데이터).
// Windows PowerShell에서도 되도록 환경 변수를 여기서 넣는다. 뒤에 붙인 인자는 next dev 로 넘긴다(예: npm run demo -- -p 3301).
import { spawn } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const next = require.resolve("next/dist/bin/next");
const env = { ...process.env, LEDGER_DEMO: "1" };
// 실제 Supabase 설정이 있어도 데모에서는 쓰지 않는다.
delete env.SUPABASE_URL;
delete env.SUPABASE_PUBLISHABLE_KEY;
const child = spawn(process.execPath, [next, "dev", ...process.argv.slice(2)], { stdio: "inherit", env });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
child.on("exit", (code) => process.exit(code ?? 0));
