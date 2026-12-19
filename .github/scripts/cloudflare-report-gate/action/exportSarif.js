import { appendFileSync, mkdtempSync, realpathSync, writeFileSync, } from "node:fs";
import { join, resolve, sep } from "node:path";
import { isRecord, sha256 } from "./findings.js";
import { convertToSarif, ExportError } from "./sarif.js";
function workspaceFile(workspace, input) {
    const file = resolve(workspace, input);
    if (!file.startsWith(workspace + sep) || realpathSync(file) !== file)
        throw new ExportError("INVALID_INPUT_PATH");
    return file;
}
function main() {
    const workspace = process.env.GITHUB_WORKSPACE;
    const temp = process.env.RUNNER_TEMP;
    const output = process.env.GITHUB_OUTPUT;
    const findings = process.env["INPUT_FINDINGS-FILE"];
    const manifest = process.env["INPUT_MANIFEST-FILE"];
    if (!workspace || !temp || !output || !findings || /[\r\n]/.test(temp))
        throw new ExportError("MISSING_ACTION_INPUT");
    const root = realpathSync(workspace);
    const sarif = convertToSarif(workspaceFile(root, findings), manifest ? workspaceFile(root, manifest) : undefined);
    const data = `${JSON.stringify(sarif)}\n`;
    const dir = mkdtempSync(join(temp, "cloudflare-sarif-"));
    const file = join(dir, "cloudflare.sarif");
    writeFileSync(file, data, { flag: "wx", mode: 0o600 });
    appendFileSync(output, `sarif-file=${file}\nsarif-sha256=${sha256(data)}\nresult-count=${sarif.runs[0].results.length}\n`);
}
try {
    main();
}
catch (error) {
    if (error instanceof ExportError)
        console.error(`::error::${error.message}`);
    else if (isRecord(error) && typeof error.syscall === "string")
        console.error("::error::Could not read the inputs or write the SARIF output.");
    else
        throw error;
    process.exitCode = 2;
}
