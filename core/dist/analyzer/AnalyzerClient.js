import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
const execFileAsync = promisify(execFile);
export class AnalyzerClient {
    analyzerPath;
    constructor(analyzerPath) {
        this.analyzerPath = analyzerPath;
    }
    async analyze(filePath, projectRoot) {
        const absoluteFilePath = path.resolve(filePath);
        const absoluteProjectRoot = path.resolve(projectRoot);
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
        return JSON.parse(cleanOutput);
    }
}
