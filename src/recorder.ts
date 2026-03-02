import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { logger } from "./utils/logger.js";

export class Recorder {
  private process: ChildProcessWithoutNullStreams | null = null;
  private exitCode: number | null = null;
  private exitSignal: NodeJS.Signals | null = null;

  start(outputPath: string, micOutputPath?: string, metaPath?: string) {
    if (this.process) {
      throw new Error("Recorder already running.");
    }

    logger.info("Starting system audio capture.");
    this.exitCode = null;
    this.exitSignal = null;
    const args = ["scripts/record.swift", "--output", outputPath, "--audio-only"];
    if (process.env.CAPTURE_MIC !== "false") {
      args.push("--include-mic");
      if (micOutputPath) {
        args.push("--mic-output", micOutputPath);
      }
    }
    if (metaPath) {
      args.push("--meta", metaPath);
    }

    this.process = spawn("swift", args, {
      stdio: ["pipe", "pipe", "pipe"],
      detached: true,
    });

    this.process.stdout.on("data", (data) => {
      logger.info(`recorder: ${data.toString().trim()}`);
    });

    this.process.stderr.on("data", (data) => {
      logger.warn(`recorder: ${data.toString().trim()}`);
    });

    this.process.on("exit", (code, signal) => {
      logger.info(`Recorder exited (${code ?? "null"} / ${signal ?? "none"}).`);
      this.exitCode = code;
      this.exitSignal = signal;
      this.process = null;
    });
  }

  async stop() {
    if (!this.process) {
      return {
        code: this.exitCode,
        signal: this.exitSignal,
      };
    }
    logger.info("Stopping capture...");
    const proc = this.process;
    await new Promise<void>((resolve) => {
      const finalize = () => resolve();

      if (proc.exitCode !== null) {
        finalize();
        return;
      }

      proc.once("exit", finalize);
      proc.once("close", finalize);

      try {
        proc.stdin?.write("STOP\n");
        proc.stdin?.end();
      } catch {
        // ignore stdin errors
      }

      const fallback = setTimeout(() => {
        try {
          proc.kill("SIGTERM");
        } catch {
          // ignore kill errors
        }
      }, 5000);

      proc.once("exit", () => clearTimeout(fallback));
    });

    return {
      code: this.exitCode,
      signal: this.exitSignal,
    };
  }
}
