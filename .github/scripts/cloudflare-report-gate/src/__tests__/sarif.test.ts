import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import Ajv from "ajv";
import draft04 from "ajv/lib/refs/json-schema-draft-04.json" with { type: "json" };
import critical from "../../samples/critical/findings.json" with { type: "json" };
import medium from "../../samples/medium/findings.json" with { type: "json" };
import unresolved from "../../samples/unresolved/findings.json" with { type: "json" };
import schema from "../../vendor/oasis/sarif-schema-2.1.0.json" with { type: "json" };
import { convertToSarif } from "../sarif.js";

const ajv = new Ajv({ schemaId: "auto" });
ajv.addMetaSchema(draft04);
const validate = ajv.compile(schema);
const actionDir = resolve(
  __dirname,
  "../../../../actions/cloudflare-export-sarif",
);
const metadata = readFileSync(join(actionDir, "action.yml"), "utf8");
const entry = metadata.match(/^\s*main: (.+)$/m)?.[1];
if (!entry) throw new Error("Missing exporter entry point");
const main = resolve(actionDir, entry);
let workspace: string;
let input: string;

beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), "sarif-caller-"));
  input = join(workspace, "completed report.json");
});

afterEach(() => {
  rmSync(workspace, { recursive: true });
});

describe("portable SARIF", () => {
  it("exports every confirmed severity before the UI cap and excludes raw report data", () => {
    const [seed] = critical;
    if (!seed) throw new Error("Missing Critical fixture");
    const severities = [
      "critical",
      "high",
      "medium",
      "low",
      "informational",
      "low",
    ];
    const reports = severities.map((overall_severity, index) => ({
      ...seed,
      fingerprint: `example-private-${index}`,
      evidence: [
        {
          file: "src/a #1.ts",
          line: index + 1,
          description: "Private evidence",
        },
        ...seed.evidence,
      ],
      severity: { ...seed.severity, overall_severity },
    }));
    writeFileSync(
      input,
      JSON.stringify([...reports, medium[1], ...unresolved]),
    );
    const log = convertToSarif(input);
    expect(validate(log)).toBe(true);
    const { results } = log.runs[0];
    expect(results.map((r) => r.properties.cloudflareSeverity)).toEqual(
      severities,
    );
    expect(results.map((r) => r.level)).toEqual([
      "error",
      "error",
      "warning",
      "warning",
      "note",
      "warning",
    ]);
    expect(results[5]?.locations[0]?.physicalLocation).toEqual({
      artifactLocation: { uri: "src/a%20%231.ts" },
      region: { startLine: 6 },
    });
    expect(new Set(results.map((r) => r.properties.findingId)).size).toBe(6);
    expect(JSON.stringify(log)).not.toMatch(
      /example-private|Private evidence|fixture-|sample\.txt|execution|placeholder|security-severity|Synthetic critical/,
    );
    expect(convertToSarif(input)).toEqual(log);
  });

  it("allows a valid empty report but rejects a missing, malformed or unsafe one", () => {
    expect(() => convertToSarif(input)).toThrow("MISSING_REPORT");
    writeFileSync(input, "[]");
    const empty = convertToSarif(input);
    expect(validate(empty)).toBe(true);
    expect(empty.runs[0].results).toEqual([]);
    writeFileSync(input, '{"findings":[]}');
    expect(() => convertToSarif(input)).toThrow("INVALID_REPORT");
    writeFileSync(
      input,
      JSON.stringify(critical).replaceAll("sample.txt", "../outside.txt"),
    );
    expect(() => convertToSarif(input)).toThrow("INVALID_REPORT");
  });
});

describe("packaged export action in a different caller workspace", () => {
  function run(findings: string, manifest = "") {
    const output = join(workspace, "outputs");
    const child = spawnSync(process.execPath, [main], {
      cwd: workspace,
      encoding: "utf8",
      env: {
        GITHUB_WORKSPACE: workspace,
        RUNNER_TEMP: workspace,
        GITHUB_OUTPUT: output,
        "INPUT_FINDINGS-FILE": findings,
        "INPUT_MANIFEST-FILE": manifest,
      },
    });
    const fields = new Map(
      (existsSync(output) ? readFileSync(output, "utf8") : "")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const i = line.indexOf("=");
          return [line.slice(0, i), line.slice(i + 1)] as const;
        }),
    );
    return { ...child, fields };
  }

  it("returns a local file with the exact digest even when policy would block", () => {
    writeFileSync(input, JSON.stringify(critical));
    const result = run("completed report.json");
    expect(result.status).toBe(0);
    expect(result.fields.get("result-count")).toBe("1");
    const path = result.fields.get("sarif-file");
    if (!path) throw new Error("Missing sarif-file");
    const bytes = readFileSync(path);
    expect(result.fields.get("sarif-sha256")).toBe(
      createHash("sha256").update(bytes).digest("hex"),
    );
    expect(bytes.toString()).toBe(`${JSON.stringify(convertToSarif(input))}\n`);
    expect(bytes.toString()).toContain('"kind":"export-only"');
    expect(result.stdout + result.stderr).not.toMatch(/fixture-|sample\.txt/);
  });

  it("refuses incomplete or mismatched metadata without leaving a publishable output", () => {
    writeFileSync(input, "[]");
    const manifest = {
      kind: "production",
      repository: "example/client",
      subjectSha: "a".repeat(40),
      scope: "service",
      complete: true,
      sha256: createHash("sha256").update("[]").digest("hex"),
    };
    for (const invalid of [
      { complete: false },
      { sha256: "0".repeat(64) },
      { kind: "sample" },
    ]) {
      writeFileSync(
        join(workspace, "manifest.json"),
        JSON.stringify({ ...manifest, ...invalid }),
      );
      const result = run(input, "manifest.json");
      expect(result.status).toBe(2);
      expect(result.stderr).toContain("INVALID_MANIFEST");
      expect(result.fields.size).toBe(0);
    }
    expect(readdirSync(workspace).sort()).toEqual([
      "completed report.json",
      "manifest.json",
    ]);
  });

  it("does not read an arbitrary file outside the caller workspace", () => {
    const result = run(resolve(__dirname, "../../samples/high/findings.json"));
    expect(result.status).toBe(2);
    expect(result.fields.size).toBe(0);
  });
});
