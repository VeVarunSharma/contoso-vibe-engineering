import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { parseJson, readFindings, SEVERITIES } from "./findings.js";

export { SEVERITIES };
const SAMPLES_DIR = fileURLToPath(new URL("../samples/", import.meta.url));
const SAMPLE_SHA = "1".repeat(40);
export const sampleName = z.enum([
  "clean",
  "medium",
  "unresolved",
  "high",
  "critical",
  "missing",
  "malformed",
  "incomplete",
  "wrong-commit",
]);

export interface SampleFinding {
  id: string;
  severity: (typeof SEVERITIES)[number];
}

export function topFindings(findings: SampleFinding[]) {
  return findings
    .sort(
      (a, b) =>
        SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) ||
        a.id.localeCompare(b.id),
    )
    .slice(0, 5);
}

const manifestSchema = z.strictObject({
  schemaRevision: z.literal("ff8913ca900023b4b50b7d0db54fb9c321d7d29f"),
  repository: z.literal("example/report-samples"),
  reports: z.record(
    sampleName,
    z.strictObject({
      subjectSha: z.string().regex(/^[a-f0-9]{40}$/),
      complete: z.boolean(),
      sha256: z.hash("sha256"),
    }),
  ),
});

function reportError(
  reason:
    | "INVALID_SAMPLE"
    | "INVALID_MANIFEST"
    | "INCOMPLETE_REPORT"
    | "WRONG_COMMIT"
    | "MISSING_REPORT"
    | "VALIDATOR_UNAVAILABLE"
    | "INVALID_REPORT"
    | "DIGEST_MISMATCH",
) {
  return { outcome: "REPORT_ERROR", reason } as const;
}

export function evaluateSample(args: string[], samplesDir = SAMPLES_DIR) {
  const input = z.tuple([sampleName]).safeParse(args);
  if (!input.success) return reportError("INVALID_SAMPLE");
  const [sample] = input.data;
  const manifestFile = join(samplesDir, "manifest.json");
  if (!lstatSync(manifestFile, { throwIfNoEntry: false })?.isFile())
    return reportError("INVALID_MANIFEST");
  const manifest = manifestSchema.safeParse(
    parseJson(readFileSync(manifestFile)),
  );
  if (!manifest.success) return reportError("INVALID_MANIFEST");
  const metadata = manifest.data.reports[sample];
  if (!metadata.complete) return reportError("INCOMPLETE_REPORT");
  if (metadata.subjectSha !== SAMPLE_SHA) return reportError("WRONG_COMMIT");

  const report = readFindings(join(samplesDir, sample, "findings.json"));
  if (report.error) return reportError(report.error);
  if (report.digest !== metadata.sha256) return reportError("DIGEST_MISMATCH");

  const counts = {
    confirmed: report.confirmed.length,
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
    informational: 0,
    unresolved: report.unresolved,
    rejected: report.rejected,
  };
  for (const { severity } of report.confirmed) counts[severity]++;
  return {
    sample,
    outcome: counts.high + counts.critical > 0 ? "POLICY_BLOCKED" : "PASS",
    counts,
    findings: topFindings(
      report.confirmed.map(({ id, severity }) => ({
        id: `SAMPLE-${id.slice(0, 12)}`,
        severity,
      })),
    ),
  } as const;
}
