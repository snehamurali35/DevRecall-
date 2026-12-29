import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import type { AnalyzerOutput, SourceFacts } from "../models/Analysis.js";
import { withSettings } from "../discovery/Understanding.js";

const execute = promisify(execFile);
// Maven compiles into one folder, so two runs at the same time can fail.
let running: Promise<unknown> = Promise.resolve();
const execFileAsync = (command: string, args: string[], options: { cwd: string; maxBuffer: number; timeout: number }) => {
    const next = running.then(() => execute(command, args, options));
    running = next.catch(() => undefined);
    return next;
};

export async function fileFingerprint(file: string): Promise<string> {
    return "sha256:" + createHash("sha256").update(await readFile(file)).digest("hex");
}

export class AnalyzerClient {

    constructor(private readonly analyzerPath: string) {}

    async indexProject(projectRoot: string): Promise<{ sources: SourceFacts[]; skipped: number; truncated: boolean }> {
        const root = path.resolve(projectRoot);
        const { stdout } = await execFileAsync(
            "/opt/homebrew/bin/mvn",
            ["-q", "-Dstyle.color=never", "compile", "exec:java",
                "-Dexec.mainClass=com.devrecall.ProjectIndexMain", `-Dexec.args="${root}"`],
            { cwd: this.analyzerPath, maxBuffer: 32 * 1024 * 1024, timeout: 90000 }
        );
        const index = JSON.parse(stdout.replace(/\x1b\[[0-9;]*m/g, "").trim()) as { sources: SourceFacts[]; skipped: number; truncated: boolean };
        return { ...index, sources: index.sources.map(withSettings) };
    }

    async analyze(
        filePath: string,
        projectRoot: string
    ): Promise<AnalyzerOutput> {

        const absoluteFilePath = path.resolve(filePath);
        const absoluteProjectRoot = path.resolve(projectRoot);

        const fingerprint = await fileFingerprint(absoluteFilePath);
        const { stdout } = await execFileAsync(
            "/opt/homebrew/bin/mvn",
            [
                "-q",
                "-Dstyle.color=never",
                "compile",
                "exec:java",
                "-Dexec.mainClass=com.devrecall.Main",
                `-Dexec.args="${absoluteFilePath}" "${absoluteProjectRoot}"`
            ],
            {
                cwd: this.analyzerPath,
                maxBuffer: 10 * 1024 * 1024,
                timeout: 60000
            }
        );

        const cleanOutput = stdout
            .replace(/\x1b\[[0-9;]*m/g, "")
            .trim();

        if (await fileFingerprint(absoluteFilePath) !== fingerprint) {
            throw new Error("Source changed during analysis; wait for the next saved snapshot.");
        }
        const output = JSON.parse(cleanOutput) as AnalyzerOutput, facts = output.analysis.sourceFacts;
        return { ...output, analysis: { ...output.analysis, ...(facts ? { sourceFacts: withSettings(facts) } : {}) }, analyzedContentFingerprint: fingerprint };
    }
}