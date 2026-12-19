import { isRecord, parseJson, readFindings, readInput, } from "./findings.js";
const SCHEMA = "https://docs.oasis-open.org/sarif/sarif/v2.1.0/errata01/os/schemas/sarif-schema-2.1.0.json";
const RULE_ID = "cloudflare/confirmed";
const LEVELS = {
    critical: "error",
    high: "error",
    medium: "warning",
    low: "warning",
    informational: "note",
};
export class ExportError extends Error {
}
function provenance(manifestFile, digest) {
    if (!manifestFile)
        return { kind: "export-only" };
    const input = readInput(manifestFile, 4096);
    if (input.error)
        throw new ExportError("INVALID_MANIFEST");
    const value = parseJson(input.bytes);
    if (!isRecord(value) ||
        Object.keys(value).length !== 6 ||
        value.kind !== "production" ||
        value.complete !== true ||
        typeof value.repository !== "string" ||
        !/^[a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+$/.test(value.repository) ||
        typeof value.subjectSha !== "string" ||
        !/^[a-f0-9]{40}$/.test(value.subjectSha) ||
        typeof value.scope !== "string" ||
        !/^[a-z0-9][a-z0-9_-]{0,62}$/.test(value.scope) ||
        value.sha256 !== digest)
        throw new ExportError("INVALID_MANIFEST");
    return {
        kind: value.kind,
        repository: value.repository,
        subjectSha: value.subjectSha,
        scope: value.scope,
        complete: value.complete,
        sha256: digest,
    };
}
function result({ id, severity, file, line }) {
    const uri = file.split("/").map(encodeURIComponent).join("/");
    return {
        ruleId: RULE_ID,
        level: LEVELS[severity],
        message: { text: `Confirmed ${severity} finding (${id.slice(0, 12)}).` },
        locations: [
            {
                physicalLocation: {
                    artifactLocation: { uri },
                    region: { startLine: line },
                },
            },
        ],
        properties: { cloudflareSeverity: severity, findingId: id },
    };
}
export function convertToSarif(findingsFile, manifestFile) {
    const report = readFindings(findingsFile);
    if (report.error)
        throw new ExportError(report.error);
    const properties = provenance(manifestFile, report.digest);
    const driver = {
        name: "Cloudflare Security Audit",
        rules: [
            {
                id: RULE_ID,
                shortDescription: { text: "Confirmed Cloudflare audit finding" },
                help: {
                    text: "Use the finding ID to consult the original audit report.",
                },
                properties: { tags: ["security"] },
            },
        ],
    };
    const results = report.confirmed.map(result);
    return {
        $schema: SCHEMA,
        version: "2.1.0",
        runs: [{ tool: { driver }, properties, results }],
    };
}
