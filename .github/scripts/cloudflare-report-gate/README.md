# Cloudflare Security Audit

Both modes use **synthetic reports**. Neither runs an audit of the PR's code.

## Find the PR result

Under **Checks**, look for **Cloudflare Security Audit (sample tests)**. It runs
when a PR to `main` is opened, reopened or updated, including drafts, if the
diff touches this package, the SARIF export action, either workflow, the shared
TypeScript base config, root `package.json`, `pnpm-workspace.yaml` or `pnpm-lock.yaml`.

On same-repository PRs, GitHub Actions updates one **Conversation** comment
on pass and fail. Forks and Dependabot get the same report in the Actions
summary only. A comment delivery failure produces a warning, not a different
gate result.

**PASS** means the tests succeeded and the samples behaved as expected. That
includes blocking High and Critical samples and rejecting unusable reports.
**FAIL** means setup, build, tests or a sample decision failed. Unavailable
results are not zero findings. This is not a required security check.

**Sample outcomes** counts reports: allowed, warned, blocked or invalid.
The score counts decisions that matched expectations, not reports allowed.
Expand **Sample decisions** to compare expected and observed results,
with mismatches first.

**Confirmed findings** counts individual confirmed sample records. Each
six-cell bar shows that severity's approximate share of the total; the
number is exact. A sliver marks a small nonzero share. Unresolved and
rejected records are separate from report errors. Expand **Sample IDs by
severity** for up to five shortened fingerprint hashes, highest severity
first. These are not CVEs or PR findings. The footer links to the run for
the displayed head commit.

## Run one sample manually

Once the [workflow](../../workflows/cloudflare-report-gate-samples.yml) is on
`main`, open **Actions > Cloudflare Security Audit > Run workflow**.
Select `main`, choose one sample and run it. Compare the job result and `SAMPLE`
summary with the table below. **Cloudflare Security Audit (manual sample)**
never comments on PRs. The failure cases should produce **red runs**.

Select **Save a downloadable sample SARIF** to export just the chosen
fixture. This defaults to off. A valid High or Critical sample still
produces a one-day Actions artifact while failing the gate. An invalid
report produces no artifact. Neither this workflow nor its PR tests
publish to GitHub Code Scanning.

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

## Reuse the exporter

See [export-only and optional GHAS examples](../../actions/cloudflare-export-sarif/README.md).
The exporter is built from TypeScript and uses only Node built-ins and
the pinned validator at runtime. Regenerate the versioned `action/` files
with `pnpm --filter @workspace/cloudflare-report-gate build:action` after
source edits. CI compares them to a clean build and exercises the action
without publishing. Tests use the [pinned OASIS schema](vendor/oasis/NOTICE)
offline and mock artifact and GHAS operations. Use actionlint 1.7.8 or newer
for Node 24 action metadata.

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
