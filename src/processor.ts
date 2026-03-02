import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { logger } from "./utils/logger.js";

const projectRoot = process.cwd();

const runCommand = async (command: string, args: string[]) => {
  logger.info(`Running: ${command} ${args.join(" ")}`);
  await new Promise<void>((resolve, reject) => {
    const proc = spawn(command, args, { stdio: "inherit" });
    proc.on("error", reject);
    proc.on("exit", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${command} exited with code ${code}`));
      }
    });
  });
};

export const normalizeAudio = async (inputPath: string, outputPath: string) => {
  await runCommand("ffmpeg", [
    "-y",
    "-i",
    inputPath,
    "-ar",
    "16000",
    "-ac",
    "1",
    "-c:a",
    "pcm_s16le",
    outputPath,
  ]);
};

export const mixAudio = async (
  systemAudioPath: string,
  micAudioPath: string,
  outputDir: string
) => {
  try {
    await fs.access(micAudioPath);
  } catch {
    return systemAudioPath;
  }

  const mixedPath = path.join(outputDir, "mixed_audio.m4a");
  const systemGain = process.env.MIX_SYSTEM_GAIN || "1.0";
  const micGain = process.env.MIX_MIC_GAIN || "0.6";
  const targetLufs = process.env.MIX_TARGET_LUFS || "-16";
  const truePeak = process.env.MIX_TRUE_PEAK || "-1.5";
  const loudnessRange = process.env.MIX_LRA || "11";
  const filter = [
    `[0:a]loudnorm=I=${targetLufs}:TP=${truePeak}:LRA=${loudnessRange},volume=${systemGain}[sys]`,
    `[1:a]loudnorm=I=${targetLufs}:TP=${truePeak}:LRA=${loudnessRange},volume=${micGain}[mic]`,
    "[sys][mic]amix=inputs=2:duration=longest:dropout_transition=2[mix]",
    "[mix]dynaudnorm,aresample=48000[mixout]",
  ].join(";");
  await runCommand("ffmpeg", [
    "-y",
    "-i",
    systemAudioPath,
    "-i",
    micAudioPath,
    "-filter_complex",
    filter,
    "-map",
    "[mixout]",
    "-c:a",
    "aac",
    mixedPath,
  ]);
  return mixedPath;
};

export const runTranscription = async (
  audioPath: string,
  outputDir: string
) => {
  const scriptPath = path.join(projectRoot, "run_whisperx.py");
  const args = [
    scriptPath,
    audioPath,
    "--output_dir",
    outputDir,
    "--model",
    "large-v2",
    // "--highlight_words",
    // "True",
    "--compute_type",
    "int8",
    "--device",
    "cpu",
    "--diarize",
    "--threads",
    "8",
  ];

  const hfToken = process.env.HF_TOKEN;
  if (hfToken) {
    args.push("--hf_token", hfToken);
  }

  const pythonBin = process.env.PYTHON_BIN || "python3";
  await runCommand(pythonBin, args);
};
