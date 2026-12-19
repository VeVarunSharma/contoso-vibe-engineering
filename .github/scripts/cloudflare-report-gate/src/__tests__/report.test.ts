import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Script } from "node:vm";
import { collectSamples } from "../report.js";

const workflow = readFileSync(
  resolve(
    __dirname,
    "..",
    "..",
    "..",
    "..",
    "workflows",
    "cloudflare-report-gate-samples.yml",
  ),
  "utf8",
).replace(/\r\n/g, "\n");

// Exercise the pinned github-script steps with no runner credentials or network.
function action(job: "summary" | "publish") {
  const block = workflow.split(`\n  ${job}:\n`)[1]?.split(/\n {2}\w+:\n/)[0];
  const script = block?.split("          script: |\n")[1];
  if (!script) throw new Error(`Missing ${job} script`);
  return new Script(`(async () => {\n${script}\n})()`, { filename: job });
}

const render = action("summary");
const post = action("publish");
const pr = { number: 12, head: { sha: "a".repeat(40) }, state: "open" };
const context = {
  repo: { owner: "example", repo: "samples" },
  payload: { pull_request: pr },
  serverUrl: "https://github.com",
  runId: 123,
  runNumber: 7,
};

afterEach(() => jest.clearAllMocks());

describe("Cloudflare Security Audit sample summary", () => {
  let report: ReturnType<typeof collectSamples>;
  beforeAll(() => {
    report = collectSamples();
  });

  async function summarize(data: unknown, result = "success", phase = "tests") {
    const core = {
      warning: jest.fn(),
      summary: { addRaw: jest.fn().mockReturnThis(), write: jest.fn() },
      setOutput: jest.fn(),
    };
    const env = {
      SAMPLES: JSON.stringify(data),
      RESULT: result,
      PHASE: phase,
      GITHUB_RUN_ATTEMPT: "2",
    };
    await render.runInNewContext({ context, core, process: { env } });
    const body: string = core.summary.addRaw.mock.calls[0][0];
    expect(core.setOutput).toHaveBeenCalledWith("body", body);
    return body;
  }

  it("separates sample outcomes from confirmed severity counts and folds the detail", async () => {
    const body = await summarize(report);
    const [overview, ids, decisions] = body.split("<details>");
    expect(overview).toContain(
      "✅ PASS · Cloudflare Security Audit (sample tests)",
    );
    expect(overview).toContain("9/9 decisions matched expectations");
    expect(overview).toContain("No PR code was audited");
    expect(overview).toContain(
      "2 allowed · ⚠️ 1 warning · 🛑 2 blocked · 📄 4 report errors",
    );
    expect(overview).toContain("3 confirmed findings");
    expect(overview).toContain("🔴 Critical | 1 | `██────`");
    expect(overview).toContain("🟠 High | 1 | `██────`");
    expect(overview).toContain("🟡 Medium | 1 | `██────`");
    expect(overview).toContain("🔵 Low | 0 | `──────`");
    expect(overview).toContain("ℹ️ Informational | 0 | `──────`");
    expect(overview).toContain("Needs validation: 1");
    expect(overview).toContain("Rejected: 1");
    expect(overview).not.toContain("SAMPLE-");
    expect(ids?.match(/SAMPLE-[a-f0-9]{12}/g)).toHaveLength(3);
    expect(decisions).toContain("✅ High | **Block → Block**");
    expect(decisions).toContain(
      "✅ Malformed | **Error → Error** · Invalid report format",
    );
    expect(body).toContain("actions/runs/123/attempts/2");
    expect(body.indexOf("Commit `aaaaaaa`")).toBeGreaterThan(
      body.lastIndexOf("</details>"),
    );
    expect(body).not.toMatch(/fixture-|sample\.txt|Synthetic high record/);
  });

  it("leads with unexpected decisions, including different report errors", async () => {
    const cases = report.cases.map((row) =>
      row.sample === "high"
        ? { ...row, actual: "PASS" }
        : row.sample === "wrong-commit"
          ? { ...row, actual: "MISSING_REPORT" }
          : row,
    );
    const body = await summarize({ ...report, cases }, "failure");
    expect(body.split("### 📊")[0]).toContain(
      "High: expected Block, observed Allow.",
    );
    expect(body).toContain("❌ FAIL");
    expect(body).toContain("7/9 decisions matched");
    expect(body).toContain("3 allowed · ⚠️ 1 warning · 🛑 1 blocked");
    const rows = body.split("\n").filter((line) => /^\| [❌✅]/u.test(line));
    expect(rows[0]).toContain("❌ High | **Block → Allow**");
    expect(rows[1]).toContain(
      "❌ Wrong commit | **Wrong commit → Missing report**",
    );
    expect(rows[2]).toContain("✅ Clean");
  });

  it("does not turn matching sample decisions into a pass after a test failure", async () => {
    const body = await summarize(report, "failure");
    expect(body).toContain("❌ FAIL");
    expect(body).toContain("Build or tests failed.");
    expect(body).toContain("9/9 sample decisions matched");
  });

  it("distinguishes valid zero counts from missing data and omits empty IDs", async () => {
    const counts = { ...report.counts, critical: 0, high: 0, medium: 0 };
    const cases = report.cases.map((row) =>
      row.actual === "POLICY_BLOCKED" ? { ...row, actual: "PASS" } : row,
    );
    const body = await summarize({ cases, counts, findings: [] }, "failure");
    expect(body).toContain("0 confirmed findings");
    expect(body.match(/`──────`/g)).toHaveLength(5);
    expect(body).not.toContain("Sample IDs");
    expect(body).not.toContain("unavailable");
  });

  it("shows tiny nonzero shares, caps large bars and counts omitted IDs", async () => {
    const extra = ["000000000001", "000000000002"].map((id) => ({
      id: `SAMPLE-${id}`,
      severity: "low",
    }));
    const body = await summarize({
      ...report,
      counts: { ...report.counts, low: 995, informational: 2 },
      findings: [...report.findings, ...extra],
    });
    expect(body).toContain("Critical | 1 | `▏─────`");
    expect(body).toContain("Low | 995 | `██████`");
    expect(body).toContain("5 shown, 995 more");
    expect(body.match(/SAMPLE-[a-f0-9]{12}/g)).toHaveLength(5);
  });

  it("withholds partial totals when a required sample cannot be evaluated", async () => {
    const unavailable = collectSamples(__dirname);
    const body = await summarize(unavailable, "failure", "samples");
    expect(body).toContain("Clean: expected Allow, observed Invalid manifest");
    expect(body).toContain("Sample totals unavailable");
    expect(body).not.toContain("| Severity |");
  });

  it("does not turn a setup failure or unsafe output into zero findings", async () => {
    const body = await summarize(undefined, "failure", "setup");
    expect(body).toContain("Setup failed.");
    expect(body).not.toMatch(/Severity|decisions matched|Sample outcomes/);
    const unsafe = await summarize({
      ...report,
      findings: report.findings.map((f) => ({ ...f, id: "@private-input" })),
    });
    expect(unsafe).toContain("Sample results unavailable");
    expect(unsafe).not.toContain("@private-input");
  });
});

describe("PR comment delivery", () => {
  const bot = { id: 41898282, login: "github-actions[bot]", type: "Bot" };

  function client() {
    const issues = {
      listComments: jest.fn(),
      createComment: jest.fn().mockResolvedValue({}),
      updateComment: jest.fn().mockResolvedValue({}),
    };
    const get = jest.fn().mockResolvedValue({ data: pr });
    const paginate = jest.fn().mockResolvedValue([]);
    const github = { rest: { issues, pulls: { get } }, paginate };
    const core = { warning: jest.fn() };
    async function publish(attempt = 1, body = "Sample tests: PASS") {
      const env = { REPORT: body, GITHUB_RUN_ATTEMPT: String(attempt) };
      await post.runInNewContext({ github, context, core, process: { env } });
    }
    return { ...issues, get, paginate, publish, warning: core.warning };
  }

  it("updates the same bot comment after a rerun, not a copied marker", async () => {
    const api = client();
    await api.publish();
    const body: string = api.createComment.mock.calls[0][0].body;
    const comment = { id: 31, user: bot, body };
    api.paginate.mockResolvedValue([
      ...Array(100).fill({ ...comment, id: 9, user: { ...bot, id: 8 } }),
      comment,
    ]);
    await api.publish();
    expect(api.updateComment).not.toHaveBeenCalled();
    await api.publish(2, "Sample tests: FAIL");
    expect(api.paginate).toHaveBeenCalledWith(api.listComments, {
      ...context.repo,
      issue_number: pr.number,
      per_page: 100,
    });
    expect(api.updateComment).toHaveBeenCalledWith({
      ...context.repo,
      comment_id: 31,
      body: expect.stringContaining("FAIL"),
    });
    expect(api.createComment).toHaveBeenCalledTimes(1);
    const newer: string = api.updateComment.mock.calls[0][0].body;
    api.paginate.mockResolvedValue([{ ...comment, body: newer }]);
    await api.publish(1);
    expect(api.updateComment).toHaveBeenCalledTimes(1);
  });

  it("does not write for a superseded head or a closed PR", async () => {
    const api = client();
    api.get.mockResolvedValueOnce({ data: { ...pr, head: { sha: "new" } } });
    await api.publish();
    api.get.mockResolvedValueOnce({ data: { ...pr, state: "closed" } });
    await api.publish();
    expect(api.createComment).not.toHaveBeenCalled();
    expect(api.updateComment).not.toHaveBeenCalled();
  });

  it("warns on a delivery error without retrying or leaking the response", async () => {
    const api = client();
    api.createComment.mockRejectedValue({ status: 403, message: "private" });
    await api.publish();
    expect(api.createComment).toHaveBeenCalledTimes(1);
    expect(api.warning).toHaveBeenCalledWith(
      expect.stringContaining("HTTP 403"),
    );
    expect(JSON.stringify(api.warning.mock.calls)).not.toContain("private");
  });

  it("keeps write access away from checkout, forks, Dependabot and dispatch", () => {
    const [readOnly, publisher] = workflow.split("\n  publish:\n");
    expect(readOnly).not.toContain("pull-requests: write");
    expect(publisher).not.toMatch(/actions\/checkout|run: (?:pnpm|node)/);
    expect(publisher).toContain("github.event_name == 'pull_request'");
    expect(publisher).toContain("head.repo.full_name == github.repository");
    expect(publisher).toContain("user.login != 'dependabot[bot]'");
  });
});
