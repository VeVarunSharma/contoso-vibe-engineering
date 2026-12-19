# Cloudflare Security Audit: export SARIF

This Node 24 action converts one **completed six-phase `findings.json`** to
SARIF 2.1.0. It does not run an audit, enforce policy, call an API or upload
anything. No submodule, pnpm install or upload token is needed. Pin both
components to the same reviewed commit when upgrading.

## Export to a local file

After a trusted step has placed the report in the caller's workspace:

```yaml
- id: export
  uses: VeVarunSharma/contoso-vibe-engineering/.github/actions/cloudflare-export-sarif@81ca4049714b1e37cc8dbfd6c62f2f670987db29
  with:
    findings-file: reports/findings.json
```

Use `steps.export.outputs.sarif-file` in another step of **the same job** to
read the file or pass it to a destination you control. `sarif-sha256` is the
digest of those exact bytes; `result-count` is the number of confirmed
records. Without a `manifest-file`, the export is marked `export-only` and
the optional GitHub publisher refuses it.

The action checks the full report, not the PR comment's five-ID preview.
Each confirmed finding gets a stable rule ID, an opaque fingerprint hash
and its first evidence file and line. It excludes unresolved and rejected
records, free text, source excerpts and execution details. Repository paths
are still visible; treat the output accordingly.

| Cloudflare label | SARIF level |
| ---------------- | ----------- |
| Critical, High   | `error`     |
| Medium, Low      | `warning`   |
| Informational    | `note`      |

The original label is in `result.properties.cloudflareSeverity`. These are
not CVSS scores. GitHub's numeric security severity is not fabricated.
Valid reports with no confirmed records produce `results: []`. Missing or
invalid input fails the action without returning a file.

## Opt in to GitHub Code Scanning

Calling [the reusable publisher](../../workflows/cloudflare-publish-sarif.yml)
selects GHAS in the **calling repository**. Use it only with a trusted,
complete report for a protected default-branch revision. The caller must
verify the origin of the report and manifest independently: a hash checks
integrity, not authorship. Never relabel a sample or partial report as
production. A complete empty result can close previous alerts for its scope.

1. Enable code scanning in the consumer repository. In its Actions variables,
   set `CLOUDFLARE_SARIF_PUBLISHERS` to the exact caller workflow path, e.g.
   `.github/workflows/approved-reports.yml` (comma or newline separated).
   Only `push`, `schedule` and `workflow_dispatch` on a protected default
   branch of a non-fork repository qualify. PR workflows cannot publish.
2. Provide the following six fields in `manifest-file`, replacing the
   placeholders. Use the caller's exact `owner/repo`, lowercase 40-hex commit
   and lowercase 64-hex SHA-256 of the original `findings.json` bytes. Use a
   stable scope per complete set of results (1-63 lowercase letters, digits,
   underscores or hyphens, starting with a letter or digit).

```json
{
  "kind": "production",
  "repository": "example/client",
  "subjectSha": "<full-commit-sha>",
  "scope": "web",
  "complete": true,
  "sha256": "<findings-file-sha256>"
}
```

3. Pass only the sanitized `cloudflare.sarif` across jobs. The caller's
   trusted report retrieval step is project-specific and not shown here.

```yaml
jobs:
  export:
    runs-on: ubuntu-latest
    permissions:
      contents: read
    outputs:
      artifact-id: ${{ steps.archive.outputs.artifact-id }}
      sarif-sha256: ${{ steps.convert.outputs.sarif-sha256 }}
    steps:
      # Retrieve and authenticate the completed report and manifest here.
      - id: convert
        uses: VeVarunSharma/contoso-vibe-engineering/.github/actions/cloudflare-export-sarif@81ca4049714b1e37cc8dbfd6c62f2f670987db29
        with:
          findings-file: reports/findings.json
          manifest-file: reports/manifest.json
      - id: archive
        uses: actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a # v7.0.1
        with:
          name: cloudflare-web-${{ github.run_attempt }}
          path: ${{ steps.convert.outputs.sarif-file }}
          if-no-files-found: error
          retention-days: 1

  publish:
    needs: export
    permissions:
      actions: read
      contents: read
      security-events: write
    uses: VeVarunSharma/contoso-vibe-engineering/.github/workflows/cloudflare-publish-sarif.yml@81ca4049714b1e37cc8dbfd6c62f2f670987db29
    with:
      artifact-id: ${{ needs.export.outputs.artifact-id }}
      sarif-sha256: ${{ needs.export.outputs.sarif-sha256 }}
      scope: web
```

Use the **file** digest, not the ZIP archive digest. The publisher accepts
one immutable artifact ID from this run and one unmodified file (up to
10 MiB). It checks the manifest against the caller, validates the sanitized
format and file locations at the exact commit, then uses GitHub's
`upload-sarif` action with category `cloudflare-security-audit/<scope>`.
It waits for processing and returns `sarif-id`. Keep policy enforcement
independent of this job: a High or Critical result should still be reported,
and a delivery failure must not overwrite the gate decision.
