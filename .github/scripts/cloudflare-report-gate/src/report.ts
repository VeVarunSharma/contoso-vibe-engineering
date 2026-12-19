import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  evaluateSample,
  sampleName,
  SEVERITIES,
  topFindings,
  type SampleFinding,
} from "./gate.js";

type Sample = (typeof sampleName.options)[number];
type Result = ReturnType<typeof evaluateSample>;
type Decision =
  | "PASS"
  | "WARN"
  | "POLICY_BLOCKED"
  | Extract<Result, { outcome: "REPORT_ERROR" }>["reason"];

const EXPECTED: Record<Sample, Decision> = {
  clean: "PASS",
  medium: "PASS",
  unresolved: "WARN",
  high: "POLICY_BLOCKED",
  critical: "POLICY_BLOCKED",
  missing: "MISSING_REPORT",
  malformed: "INVALID_REPORT",
  incomplete: "INCOMPLETE_REPORT",
  "wrong-commit": "WRONG_COMMIT",
};

function decision(result: Result): Decision {
  if (result.outcome === "REPORT_ERROR") return result.reason;
  if (result.outcome === "POLICY_BLOCKED") return result.outcome;
  return result.counts.unresolved ? "WARN" : "PASS";
}

export function collectSamples(samplesDir?: string) {
  const counts = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
    informational: 0,
    unresolved: 0,
    rejected: 0,
  };
  const findings: SampleFinding[] = [];
  const cases = sampleName.options.map((sample) => {
    const result = evaluateSample([sample], samplesDir);
    if (result.outcome !== "REPORT_ERROR") {
      for (const severity of SEVERITIES)
        counts[severity] += result.counts[severity];
      counts.unresolved += result.counts.unresolved;
      counts.rejected += result.counts.rejected;
      findings.push(...result.findings);
    }
    return { sample, expected: EXPECTED[sample], actual: decision(result) };
  });
  return { cases, counts, findings: topFindings(findings) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const output = process.env.GITHUB_OUTPUT;
  if (!output)
    throw new Error("GITHUB_OUTPUT is required for the sample report");
  const report = collectSamples();
  appendFileSync(output, `samples=${JSON.stringify(report)}\n`);
  if (report.cases.some(({ expected, actual }) => actual !== expected)) {
    console.error("::error::A sample returned an unexpected decision.");
    process.exitCode = 1;
  }
}
