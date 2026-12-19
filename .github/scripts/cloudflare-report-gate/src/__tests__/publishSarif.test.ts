import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Script } from "node:vm";
import high from "../../samples/high/findings.json" with { type: "json" };
import { convertToSarif } from "../sarif.js";

const workflow = readFileSync(
  resolve(__dirname, "../../../../workflows/cloudflare-publish-sarif.yml"),
  "utf8",
).replace(/\r\n/g, "\n");

// Execute the workflow's guards in order, substituting local fakes for all
// network actions. The only files in this workspace are synthetic inputs.
const steps = workflow.split(/^ {6}- /m).slice(1);
const sha = "a".repeat(40);
const digest = (data: string) =>
  createHash("sha256").update(data).digest("hex");
let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sarif-publish-"));
});
afterEach(() => {
  jest.clearAllMocks();
  rmSync(root, { recursive: true });
});

function publisher({ empty = false, localOnly = false } = {}) {
  const repository = "example/client";
  const path = ".github/workflows/approved.yml";
  const context = {
    repo: { owner: "example", repo: "client" },
    payload: { repository: { fork: false, default_branch: "main" } },
    ref: "refs/heads/main",
    eventName: "push",
    sha,
    runId: 42,
  };
  const artifact = {
    id: 101,
    expired: false,
    workflow_run: { id: context.runId, head_sha: sha },
  };
  const actions = {
    getWorkflowRun: jest.fn().mockResolvedValue({
      data: {
        path,
        head_sha: sha,
        head_branch: "main",
        head_repository: { full_name: repository },
        event: "push",
      },
    }),
    getArtifact: jest.fn().mockResolvedValue({ data: artifact }),
  };
  const input = join(root, "findings.json");
  const manifest = join(root, "manifest.json");
  const bytes = JSON.stringify(empty ? [] : high);
  writeFileSync(input, bytes);
  writeFileSync(
    manifest,
    JSON.stringify({
      kind: "production",
      repository,
      subjectSha: sha,
      complete: true,
      scope: "web",
      sha256: digest(bytes),
    }),
  );
  const log = convertToSarif(input, localOnly ? undefined : manifest);
  const workspace = join(root, "checkout");
  const directory = join(root, "artifact");
  const env = {
    APPROVED_WORKFLOWS: path,
    REF_PROTECTED: "true",
    ARTIFACT_ID: String(artifact.id),
    SCOPE: "web",
    SARIF_SHA256: "",
    GITHUB_WORKSPACE: workspace,
    REPORT_DIR: directory,
  };
  const download = jest.fn((data: string) => {
    mkdirSync(directory);
    writeFileSync(join(directory, "cloudflare.sarif"), data);
  });
  const upload = jest.fn().mockResolvedValue("mock-sarif-id");
  async function run() {
    const data = `${JSON.stringify(log)}\n`;
    env.SARIF_SHA256 ||= digest(data);
    for (const step of steps) {
      if (step.includes("uses: actions/github-script@")) {
        const script = step.match(
          /^ {10}script: \|\n((?: {12}.*\n|\n)+)/m,
        )?.[1];
        if (!script) throw new Error("Missing publisher guard");
        await new Script(`(async () => {\n${script}\n})()`).runInNewContext({
          context,
          github: { rest: { actions } },
          process: { env },
          require: createRequire(import.meta.url),
          Buffer,
        });
      } else if (step.includes("uses: actions/checkout@")) {
        mkdirSync(workspace);
        writeFileSync(join(workspace, "sample.txt"), "one line\n");
      } else if (step.includes("uses: actions/download-artifact@")) {
        download(data);
      } else if (step.includes("uses: github/codeql-action/upload-sarif@")) {
        return upload(join(directory, "cloudflare.sarif"));
      }
    }
    throw new Error("Missing SARIF uploader");
  }
  return { env, run, artifact, context, log, download, upload };
}

describe("optional GHAS workflow", () => {
  it.each([false, true])(
    "accepts a verified complete scope (empty: %s)",
    async (empty) => {
      const client = publisher({ empty });
      await expect(client.run()).resolves.toBe("mock-sarif-id");
      expect(client.upload).toHaveBeenCalledTimes(1);
      expect(client.log.runs[0].results).toHaveLength(empty ? 0 : 1);
    },
  );

  it.each([
    ["unapproved", "not an approved"],
    ["unprotected", "protected default branch"],
    ["fork", "non-fork repository"],
    ["PR", "protected default branch"],
    ["different run", "this exact workflow run"],
    ["multiple IDs", "Invalid artifact ID"],
  ])("denies %s before accessing the artifact", async (reason, message) => {
    const client = publisher();
    if (reason === "unapproved") client.env.APPROVED_WORKFLOWS = "";
    if (reason === "unprotected") client.env.REF_PROTECTED = "false";
    if (reason === "fork") client.context.payload.repository.fork = true;
    if (reason === "PR") client.context.eventName = "pull_request";
    if (reason === "different run") client.artifact.workflow_run.id++;
    if (reason === "multiple IDs") client.env.ARTIFACT_ID = "101,102";
    await expect(client.run()).rejects.toThrow(message);
    expect(client.download).not.toHaveBeenCalled();
    expect(client.upload).not.toHaveBeenCalled();
  });

  it.each([
    ["sample", "production manifest"],
    ["wrong digest", "digest mismatch"],
    ["wrong scope", "production manifest"],
    ["wrong commit", "production manifest"],
    ["duplicate", "duplicate SARIF result"],
    ["missing line", "line does not exist"],
    ["extra text", "Unexpected or duplicate"],
  ])("refuses %s before the uploader", async (reason, message) => {
    const client = publisher({ localOnly: reason === "sample" });
    const run = client.log.runs[0];
    const [result] = run.results;
    const location = result?.locations[0]?.physicalLocation;
    if (!result || !location) throw new Error("Missing synthetic location");
    if (reason === "wrong digest") client.env.SARIF_SHA256 = "0".repeat(64);
    if (reason === "wrong scope") client.env.SCOPE = "api";
    if (reason === "wrong commit")
      Object.assign(run.properties, { subjectSha: "b".repeat(40) });
    if (reason === "duplicate") run.results.push(result);
    if (reason === "missing line") location.region.startLine = 2;
    if (reason === "extra text") result.message.text = "private description";
    await expect(client.run()).rejects.toThrow(message);
    expect(client.download).toHaveBeenCalledTimes(1);
    expect(client.upload).not.toHaveBeenCalled();
  });

  it("waits for processing and propagates errors without retrying the upload", async () => {
    const client = publisher();
    client.upload.mockRejectedValue(new Error("Processing failed"));
    await expect(client.run()).rejects.toThrow("Processing failed");
    expect(client.upload).toHaveBeenCalledTimes(1);
    expect(workflow).toContain("wait-for-processing: true");
    expect(workflow).toContain("needs: authorize");
    expect(workflow).not.toMatch(/continue-on-error|pull_request_target/);
    expect(workflow.split("  publish:\n")[0]).not.toContain(
      "security-events: write",
    );
  });
});
