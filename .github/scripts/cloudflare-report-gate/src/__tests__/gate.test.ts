import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import high from "../../samples/high/findings.json" with { type: "json" };
import manifest from "../../samples/manifest.json" with { type: "json" };
import unresolved from "../../samples/unresolved/findings.json" with { type: "json" };
import { evaluateSample } from "../gate.js";

const cli = resolve(__dirname, "..", "..", "dist", "cli.js");
let scratch: string;

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "cloudflare-report-gate-"));
});

afterEach(() => {
  rmSync(scratch, { recursive: true });
});

describe("sample gate CLI", () => {
  it.each([
    ["clean", 0, "PASS", "Confirmed: 0"],
    ["medium", 0, "PASS", "Rejected: 1"],
    ["unresolved", 0, "PASS", "Needs validation: 1"],
    ["high", 1, "POLICY_BLOCKED", "High: 1"],
    ["critical", 1, "POLICY_BLOCKED", "Critical: 1"],
    ["missing", 2, "REPORT_ERROR", "MISSING_REPORT"],
    ["malformed", 2, "REPORT_ERROR", "INVALID_REPORT"],
    ["incomplete", 2, "REPORT_ERROR", "INCOMPLETE_REPORT"],
    ["wrong-commit", 2, "REPORT_ERROR", "WRONG_COMMIT"],
    ["../not-a-sample", 2, "REPORT_ERROR", "INVALID_SAMPLE"],
  ] as const)(
    "evaluates %s without printing report content",
    (sample, code, outcome, detail) => {
      const summaryFile = join(scratch, "summary");
      const run = spawnSync(process.execPath, [cli, sample], {
        encoding: "utf8",
        env: { ...process.env, GITHUB_STEP_SUMMARY: summaryFile },
      });
      expect(run.status).toBe(code);
      const summary = readFileSync(summaryFile, "utf8");
      expect(summary).toBe(run.stdout);
      expect(summary).toContain(`SAMPLE: ${outcome}`);
      expect(summary).toContain(detail);
      expect(run.stderr.includes("::warning::")).toBe(sample === "unresolved");
      expect(summary + run.stderr).not.toMatch(
        /fixture-|Synthetic|sample\.txt|not-a-sample|missing required|\$\[0\]/,
      );
    },
  );
});

describe("report validation and policy", () => {
  function evaluate(bytes: string, metadata: Record<string, unknown> = {}) {
    mkdirSync(join(scratch, "clean"));
    writeFileSync(join(scratch, "clean", "findings.json"), bytes);
    const clean = {
      ...manifest.reports.clean,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      ...metadata,
    };
    writeFileSync(
      join(scratch, "manifest.json"),
      JSON.stringify({ ...manifest, reports: { ...manifest.reports, clean } }),
    );
    return evaluateSample(["clean"], scratch);
  }

  it("counts unresolved records even when a confirmed finding blocks", () => {
    expect(evaluate(JSON.stringify([...high, ...unresolved]))).toMatchObject({
      outcome: "POLICY_BLOCKED",
      counts: { high: 1, unresolved: 1 },
    });
  });

  it.each([
    ["truncated JSON", "["],
    ["other report formats", '{"findings":[]}'],
    ["duplicate fingerprints", JSON.stringify([...high, ...high])],
    ["invisible titles", JSON.stringify([{ ...high[0], title: " " }])],
    [
      "unknown verdicts after a blocker",
      JSON.stringify([...high, { verdict: "unknown" }]),
    ],
  ])("rejects %s before making a policy decision", (_, bytes) => {
    expect(evaluate(bytes)).toEqual({
      outcome: "REPORT_ERROR",
      reason: "INVALID_REPORT",
    });
  });

  it("rejects a changed report even when its JSON is valid", () => {
    expect(evaluate("[]", { sha256: "0".repeat(64) })).toEqual({
      outcome: "REPORT_ERROR",
      reason: "DIGEST_MISMATCH",
    });
  });

  it("rejects invalid completion metadata rather than coercing it", () => {
    expect(evaluate("[]", { complete: "true" })).toEqual({
      outcome: "REPORT_ERROR",
      reason: "INVALID_MANIFEST",
    });
  });
});
