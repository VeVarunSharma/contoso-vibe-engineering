# Cloudflare Security Audit

Both modes use **synthetic reports**. Neither runs an audit of the PR's code.

## Find the PR result

Under **Checks**, look for **Cloudflare Security Audit (sample tests)**. It runs
when a PR to `main` is opened, reopened or updated, including drafts, if the
diff touches this package, its workflow, the shared TypeScript base config,
root `package.json`, `pnpm-workspace.yaml` or `pnpm-lock.yaml`.

On same-repository PRs, GitHub Actions updates one **Conversation** comment
on pass and fail. It shows the head commit, run link and reason. Expand
**Per-sample decisions** to compare expected and observed results. Forks and
Dependabot get the same report in the Actions summary only. A comment delivery
failure produces a warning, not a different gate result.

**PASS** means the tests succeeded and the samples behaved as expected. That
includes blocking High and Critical samples and rejecting unusable reports.
**FAIL** means setup, build, tests or a sample decision failed. Unavailable
results are not zero findings. This is not a required security check.

Only validated, confirmed sample records count toward Critical, High, Medium,
Low and Informational totals. Unresolved and rejected records are separate.
The report lists up to five opaque `SAMPLE-` IDs, highest severity first.
These are shortened hashes of sample fingerprints, not CVEs or PR findings.

## Run one sample manually

Once the [workflow](../../workflows/cloudflare-report-gate-samples.yml) is on
`main`, open **Actions > Cloudflare Security Audit > Run workflow**.
Select `main`, choose one sample and run it. Compare the job result and `SAMPLE`
summary with the table below. **Cloudflare Security Audit (manual sample)**
never comments on PRs. The failure cases should produce **red runs**.

| Sample                       | Job  | CLI exit | Expected result                                                                |
| ---------------------------- | ---- | -------- | ------------------------------------------------------------------------------ |
| `clean`                      | Pass | 0        | Complete, matching empty report                                                |
| `medium`                     | Pass | 0        | Confirmed Medium and one rejected record                                       |
| `unresolved`                 | Pass | 0        | Warning for `needs_validation`                                                 |
| `high`, `critical`           | Fail | 1        | `POLICY_BLOCKED`                                                               |
| `missing`, `malformed`       | Fail | 2        | `REPORT_ERROR`: `MISSING_REPORT` or `INVALID_REPORT`                           |
| `incomplete`, `wrong-commit` | Fail | 2        | `REPORT_ERROR`: `INCOMPLETE_REPORT` or `WRONG_COMMIT`, even for an empty array |

Only `confirmed` records with `severity.overall_severity` of `high` or
`critical` block a valid report. Warnings never cancel a block. A report error
means there is **no valid policy decision**. Check the sample, manifest and
validator before retrying. The job prints counts and fixed codes, not report
text or validator diagnostics.

From the repository root in PowerShell, using Node.js 24 and the repo's pnpm:

```powershell
pnpm --filter @workspace/cloudflare-report-gate... install --frozen-lockfile --ignore-scripts
pnpm --filter @workspace/cloudflare-report-gate build
node .\.github\scripts\cloudflare-report-gate\dist\cli.js high
$LASTEXITCODE
```

Use `pnpm --filter @workspace/cloudflare-report-gate test --runInBand` to check
all cases locally. The test suite expects the failing samples to exit nonzero.

## Report contract

`vendor/cloudflare` contains the unmodified `report-schema.json`,
`validate-findings.cjs` and `safe-open.cjs` from
[cloudflare/security-audit-skill at ff8913c](https://github.com/cloudflare/security-audit-skill/tree/ff8913ca900023b4b50b7d0db54fb9c321d7d29f/skills/security-audit)
under the [MIT license](vendor/cloudflare/LICENSE). The offline validator checks
the six-phase `findings.json` array, not unit-review objects, diff reports or
Markdown. It runs without a repository root or source lookups.

The array alone does not prove completion or commit identity. The gate checks
[sample metadata](samples/manifest.json) against a fixed synthetic repository,
commit and schema revision, and compares the SHA-256 of the report's exact
bytes (LF line endings). The `missing` case intentionally has no file. The
manifest is a fixture, not proof of origin.

**Before requiring a PR check:** use a separate, protected workflow and a
trusted source that binds a complete report and its digest to the repository,
scope and current PR head SHA. Verify that a new push invalidates the old result
and that a missing report blocks the merge without triggering repeated factory
repairs. Require only the live check on `main`, never this sample job.
