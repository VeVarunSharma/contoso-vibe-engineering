import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, fstatSync, mkdtempSync, readSync, rmSync, writeFileSync, } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
const VALIDATOR = fileURLToPath(new URL("../vendor/cloudflare/validate-findings.cjs", import.meta.url));
const { createOpener, SafeOpenError, } = createRequire(import.meta.url)("../vendor/cloudflare/safe-open.cjs");
const { openWithoutFollowing } = createOpener({ env: {} });
export const SEVERITIES = [
    "critical",
    "high",
    "medium",
    "low",
    "informational",
];
export function sha256(bytes) {
    return createHash("sha256").update(bytes).digest("hex");
}
export function parseJson(bytes) {
    try {
        return JSON.parse(bytes.toString("utf8"));
    }
    catch (error) {
        if (error instanceof SyntaxError)
            return undefined;
        throw error;
    }
}
export function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
export function readInput(file, limit) {
    let fd;
    try {
        fd = openWithoutFollowing(file);
        const { size } = fstatSync(fd);
        if (size > limit)
            return { error: "INVALID_REPORT" };
        const bytes = Buffer.alloc(size + 1);
        let offset = 0;
        while (offset < bytes.length) {
            const n = readSync(fd, bytes, offset, bytes.length - offset, null);
            if (n === 0)
                break;
            offset += n;
        }
        if (offset !== size)
            return { error: "INVALID_REPORT" };
        return { bytes: bytes.subarray(0, size) };
    }
    catch (error) {
        if (error instanceof SafeOpenError)
            return { error: "INVALID_REPORT" };
        if (isRecord(error) && error.code === "ENOENT")
            return { error: "MISSING_REPORT" };
        throw error;
    }
    finally {
        if (fd !== undefined)
            closeSync(fd);
    }
}
export function readFindings(file) {
    const input = readInput(file, 5 * 1024 * 1024);
    if (input.error)
        return input;
    const { bytes } = input;
    // The pinned CLI checks duplicate keys in raw JSON. Validate exactly the
    // bytes used for the digest and projection, not a second read of the input.
    const dir = mkdtempSync(join(tmpdir(), "cloudflare-validate-"));
    try {
        const snapshot = join(dir, "findings.json");
        writeFileSync(snapshot, bytes, { flag: "wx", mode: 0o600 });
        const validation = spawnSync(process.execPath, [VALIDATOR, snapshot], {
            stdio: "ignore",
            env: {},
        });
        if (validation.error || validation.signal)
            return { error: "VALIDATOR_UNAVAILABLE" };
        if (validation.status !== 0)
            return { error: "INVALID_REPORT" };
    }
    finally {
        rmSync(dir, { recursive: true });
    }
    const records = parseJson(bytes);
    if (!Array.isArray(records))
        return { error: "INVALID_REPORT" };
    const confirmed = [];
    let unresolved = 0;
    let rejected = 0;
    for (const record of records) {
        if (!isRecord(record))
            return { error: "INVALID_REPORT" };
        if (record.verdict === "needs_validation") {
            unresolved++;
        }
        else if (record.verdict === "rejected") {
            rejected++;
        }
        else {
            const level = isRecord(record.severity) && record.severity.overall_severity;
            const severity = SEVERITIES.find((name) => name === level);
            const location = Array.isArray(record.evidence) && record.evidence[0];
            if (record.verdict !== "confirmed" ||
                typeof record.fingerprint !== "string" ||
                !severity ||
                !isRecord(location) ||
                typeof location.file !== "string" ||
                typeof location.line !== "number")
                return { error: "INVALID_REPORT" };
            confirmed.push({
                id: sha256(record.fingerprint),
                severity,
                file: location.file,
                line: location.line,
            });
        }
    }
    return { confirmed, unresolved, rejected, digest: sha256(bytes) };
}
