import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
const execFileAsync = promisify(execFile);
export async function fileFingerprint(file) {
    return "sha256:" + createHash("sha256").update(await readFile(file)).digest("hex");
}
export class AnalyzerClient {
    analyzerPath;
    constructor(analyzerPath) {
        this.analyzerPath = analyzerPath;
    }
    async indexProject(projectRoot) {
        const root = path.resolve(projectRoot);
        const { stdout } = await execFileAsync("/opt/homebrew/bin/mvn", ["-q", "-Dstyle.color=never", "compile", "exec:java",
            "-Dexec.mainClass=com.devrecall.ProjectIndexMain", `-Dexec.args="${root}"`], { cwd: this.analyzerPath, maxBuffer: 32 * 1024 * 1024, timeout: 90000 });
        return JSON.parse(stdout.replace(/\x1b\[[0-9;]*m/g, "").trim());
    }
    async analyze(filePath, projectRoot) {
        const absoluteFilePath = path.resolve(filePath);
        const absoluteProjectRoot = path.resolve(projectRoot);
        const fingerprint = await fileFingerprint(absoluteFilePath);
        const { stdout } = await execFileAsync("/opt/homebrew/bin/mvn", [
            "-q",
            "-Dstyle.color=never",
            "compile",
            "exec:java",
            "-Dexec.mainClass=com.devrecall.Main",
            `-Dexec.args="${absoluteFilePath}" "${absoluteProjectRoot}"`
        ], {
            cwd: this.analyzerPath,
            maxBuffer: 10 * 1024 * 1024,
            timeout: 60000
        });
        const cleanOutput = stdout
            .replace(/\x1b\[[0-9;]*m/g, "")
            .trim();
        if (await fileFingerprint(absoluteFilePath) !== fingerprint) {
            throw new Error("Source changed during analysis; wait for the next saved snapshot.");
        }
        return { ...JSON.parse(cleanOutput), analyzedContentFingerprint: fingerprint };
    }
}
