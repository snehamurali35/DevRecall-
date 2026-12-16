import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import type { AnalyzerOutput } from "../models/Analysis.js";

const execFileAsync = promisify(execFile);

export class AnalyzerClient {

    constructor(private readonly analyzerPath: string) {}

    async analyze(
        filePath: string,
        projectRoot: string
    ): Promise<AnalyzerOutput> {

        const absoluteFilePath = path.resolve(filePath);
        const absoluteProjectRoot = path.resolve(projectRoot);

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

        return JSON.parse(cleanOutput) as AnalyzerOutput;
    }
}