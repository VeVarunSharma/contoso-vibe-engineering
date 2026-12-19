import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { evaluateSample } from "./gate.js";

const EXIT_CODES = { PASS: 0, POLICY_BLOCKED: 1, REPORT_ERROR: 2 };
const result = evaluateSample(
  process.argv.slice(2),
  fileURLToPath(new URL("../samples/", import.meta.url)),
);

let summary = `### SAMPLE: ${result.outcome}\n\n`;
if (result.outcome === "REPORT_ERROR") {
  summary += `Report error: ${result.reason}`;
  console.error(`::error::Sample report error: ${result.reason}`);
} else {
  const { confirmed, high, critical, unresolved, rejected } = result.counts;
  summary += `Confirmed: ${confirmed} (High: ${high}, Critical: ${critical}). Needs validation: ${unresolved}. Rejected: ${rejected}.`;
  if (unresolved > 0)
    console.warn(
      `::warning::Sample findings needing validation: ${unresolved}`,
    );
  if (result.outcome === "POLICY_BLOCKED")
    console.error("::error::Confirmed High or Critical sample findings.");
}

console.log(summary);
if (process.env.GITHUB_STEP_SUMMARY)
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
process.exitCode = EXIT_CODES[result.outcome];
