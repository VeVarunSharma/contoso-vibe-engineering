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

  it("explains a passing suite with expected blocks and omits invalid report data", async () => {
    const body = await summarize(report);
    expect(body).toContain("Cloudflare Security Audit (sample tests) - PASS");
    expect(body).toContain("not findings about the PR code");
    expect(body).toContain("| 3 | 1 | 1 | 1 | 0 | 0 |");
    expect(body).toContain("Needs validation: **1**");
    expect(body).toContain("Rejected: **1**");
    expect(body).toContain("rejected 4 unusable reports");
    expect(body).toContain("high | `POLICY_BLOCKED` | `POLICY_BLOCKED`");
    expect(body).toContain("malformed | `INVALID_REPORT` | `INVALID_REPORT`");
    expect(body).toContain("actions/runs/123/attempts/2");
    expect(body).toContain("`aaaaaaa`");
    expect(body.match(/SAMPLE-[a-f0-9]{12}/g)).toHaveLength(3);
    expect(body).not.toMatch(/fixture-|sample\.txt|Synthetic high record/);
  });

  it("calls out an unexpected pass instead of treating it as a clean sample", async () => {
    const cases = report.cases.map((row) =>
      row.sample === "high" ? { ...row, actual: "PASS" } : row,
    );
    const body = await summarize({ ...report, cases }, "failure");
    expect(body).toContain("sample tests) - FAIL");
    expect(body).toContain("high: expected `POLICY_BLOCKED`, got `PASS`");
  });

  it("withholds partial totals when a required sample cannot be evaluated", async () => {
    const unavailable = collectSamples(__dirname);
    const body = await summarize(unavailable, "failure", "samples");
    expect(body).toContain("clean: expected `PASS`, got `INVALID_MANIFEST`");
    expect(body).toContain("Sample totals unavailable");
    expect(body).not.toContain("| Critical |");
  });

  it("does not turn a setup failure or unsafe output into zero findings", async () => {
    const body = await summarize(undefined, "failure", "setup");
    expect(body).toContain("Setup failed.");
    expect(body).not.toContain("| Critical |");
    const unsafe = await summarize({
      ...report,
      findings: report.findings.map((f) => ({ ...f, id: "@private-input" })),
    });
    expect(unsafe).toContain("totals are unavailable");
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
