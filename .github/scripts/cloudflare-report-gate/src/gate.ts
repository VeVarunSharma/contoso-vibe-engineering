import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const VALIDATOR = fileURLToPath(
  new URL("../vendor/cloudflare/validate-findings.cjs", import.meta.url),
);
const SAMPLES_DIR = fileURLToPath(new URL("../samples/", import.meta.url));
const SAMPLE_SHA = "1".repeat(40);
export const SEVERITIES = [
  "critical",
  "high",
  "medium",
  "low",
  "informational",
] as const;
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

// Only project the fields used by policy after Cloudflare validates the full file.
const policyFields = z.array(
  z.discriminatedUnion("verdict", [
    z.object({
      verdict: z.literal("confirmed"),
      fingerprint: z.string(),
      severity: z.object({ overall_severity: z.enum(SEVERITIES) }),
    }),
    z.object({ verdict: z.enum(["needs_validation", "rejected"]) }),
  ]),
);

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

function parseJson(bytes: Buffer): unknown {
  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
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

  const file = join(samplesDir, sample, "findings.json");
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile())
    return reportError("MISSING_REPORT");
  // The CLI checks raw JSON (including duplicate keys). Diagnostics can contain report text.
  const validation = spawnSync(process.execPath, [VALIDATOR, file], {
    stdio: "ignore",
  });
  if (validation.error || validation.signal)
    return reportError("VALIDATOR_UNAVAILABLE");
  if (validation.status !== 0) return reportError("INVALID_REPORT");

  const bytes = readFileSync(file);
  if (createHash("sha256").update(bytes).digest("hex") !== metadata.sha256)
    return reportError("DIGEST_MISMATCH");
  const findings = policyFields.safeParse(parseJson(bytes));
  if (!findings.success) return reportError("INVALID_REPORT");

  const counts = {
    confirmed: 0,
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
    informational: 0,
    unresolved: 0,
    rejected: 0,
  };
  const confirmed: SampleFinding[] = [];
  for (const finding of findings.data) {
    if (finding.verdict === "confirmed") {
      counts.confirmed++;
      const severity = finding.severity.overall_severity;
      counts[severity]++;
      const digest = createHash("sha256")
        .update(finding.fingerprint)
        .digest("hex");
      confirmed.push({ id: `SAMPLE-${digest.slice(0, 12)}`, severity });
    } else if (finding.verdict === "needs_validation") {
      counts.unresolved++;
    } else {
      counts.rejected++;
    }
  }
  return {
    outcome: counts.high + counts.critical > 0 ? "POLICY_BLOCKED" : "PASS",
    counts,
    findings: topFindings(confirmed),
  } as const;
}
