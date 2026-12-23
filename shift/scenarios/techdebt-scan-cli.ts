import { scanTechDebt } from "./techdebt-scan.js";

async function main() {
  try {
    const result = await scanTechDebt(["shift", "scripts"]);
    console.log(JSON.stringify(result));
  } catch (err: any) {
    console.error(err?.message || err);
    process.exitCode = 1;
  }
}

void main();
