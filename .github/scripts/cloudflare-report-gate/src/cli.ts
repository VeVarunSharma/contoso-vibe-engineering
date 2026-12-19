import { appendFileSync } from "node:fs";
import { evaluateSample } from "./gate.js";

const EXIT_CODES = { PASS: 0, POLICY_BLOCKED: 1, REPORT_ERROR: 2 };
const result = evaluateSample(process.argv.slice(2));

let summary = `### Cloudflare Security Audit (manual sample) - SAMPLE: ${result.outcome}\n\nSample data only. This is not an audit of PR code.\n\n`;
if (result.outcome === "REPORT_ERROR") {
  summary += `Report error: ${result.reason}`;
  console.error(`::error::Sample report error: ${result.reason}`);
} else {
  const {
    confirmed,
    critical,
    high,
    medium,
    low,
    informational,
    unresolved,
    rejected,
  } = result.counts;
  summary +=
    result.outcome === "POLICY_BLOCKED"
      ? "Blocked: at least one confirmed High or Critical sample finding."
      : "Passed: no confirmed High or Critical sample findings.";
  summary += `\n\nConfirmed: ${confirmed} (Critical: ${critical}, High: ${high}, Medium: ${medium}, Low: ${low}, Informational: ${informational}). Needs validation: ${unresolved}. Rejected: ${rejected}.`;
  for (const finding of result.findings)
    summary += `\n\n\`${finding.id}\` - ${finding.severity}`;
  if (confirmed > result.findings.length)
    summary += `\n\n${confirmed - result.findings.length} more confirmed.`;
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
if (process.env.GITHUB_OUTPUT && result.outcome !== "REPORT_ERROR")
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    `validated-sample=${result.sample}\n`,
  );
process.exitCode = EXIT_CODES[result.outcome];
