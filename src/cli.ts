import dotenv from "dotenv";
import path from "node:path";
import fs from "node:fs/promises";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { getCurrentMeeting } from "./calendar.js";
import { Recorder } from "./recorder.js";
import { mixAudio, normalizeAudio, runTranscription } from "./processor.js";
import { createRunDirectory, ensureDir } from "./utils/files.js";
import { logger } from "./utils/logger.js";

dotenv.config();

const waitForStopSignal = async () => {
  const rl = readline.createInterface({ input, output });
  logger.info("Type 'stop' and press Enter to end recording.");

  const stopPromise = new Promise<void>((resolve) => {
    process.once("SIGINT", () => resolve());
    process.once("SIGTERM", () => resolve());
  });

  const inputPromise = (async () => {
    while (true) {
      const answer = (await rl.question("> ")).trim().toLowerCase();
      if (answer === "stop" || answer === "s") {
        return;
      }
    }
  })();

  await Promise.race([stopPromise, inputPromise]);
  rl.close();
};

const promptYesNo = async (question: string) => {
  const rl = readline.createInterface({ input, output });
  while (true) {
    const answer = (await rl.question(`${question} (y/n) `))
      .trim()
      .toLowerCase();
    if (answer === "y" || answer === "yes") {
      rl.close();
      return true;
    }
    if (answer === "n" || answer === "no") {
      rl.close();
      return false;
    }
  }
};

type CaptureMeta = {
  outputDeviceName?: string;
  outputTransportType?: number;
  isBuiltinSpeaker?: boolean;
};

const readCaptureMeta = async (metaPath: string) => {
  try {
    const raw = await fs.readFile(metaPath, "utf-8");
    return JSON.parse(raw) as CaptureMeta;
  } catch {
    return null;
  }
};

const fileExists = async (filePath: string) => {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
};

const resolveAudioForTranscription = async (inputPath: string) => {
  const stat = await fs.stat(inputPath);
  if (stat.isFile()) {
    return inputPath;
  }

  const micCapturePath = path.join(inputPath, "mic_audio.m4a");
  const rawCapturePath = path.join(inputPath, "raw_audio.m4a");
  const mixedPath = path.join(inputPath, "mixed_audio.m4a");
  const metaPath = path.join(inputPath, "capture_meta.json");

  const meta = await readCaptureMeta(metaPath);
  if (meta?.isBuiltinSpeaker && (await fileExists(micCapturePath))) {
    return micCapturePath;
  }

  if (await fileExists(mixedPath)) {
    return mixedPath;
  }

  if (await fileExists(rawCapturePath)) {
    return rawCapturePath;
  }

  if (await fileExists(micCapturePath)) {
    return micCapturePath;
  }

  throw new Error(`No audio files found in ${inputPath}`);
};

const runTranscriptionFlow = async (audioPath: string, outputDir: string) => {
  const normalizedAudioPath = path.join(outputDir, "input_fixed.wav");
  logger.info("Normalizing audio with ffmpeg...");
  await normalizeAudio(audioPath, normalizedAudioPath);

  logger.info("Running WhisperX transcription...");
  await runTranscription(normalizedAudioPath, outputDir);
};

const main = async () => {
  logger.info("Meeting assistant starting up.");

  const args = process.argv.slice(2);
  const arg0 = args[0];
  if (arg0 && arg0 !== "--transcribe" && arg0 !== "--transibe") {
    throw new Error(
      `Unknown argument: ${arg0}. Did you mean "--transcribe"?`
    );
  }
  if (arg0 === "--transcribe" || arg0 === "--transibe") {
    const target = args[1];
    if (!target) {
      throw new Error("Usage: --transcribe <audio-file-or-folder>");
    }
    const resolvedAudio = await resolveAudioForTranscription(target);
    const outputDir = (await fs.stat(target)).isDirectory()
      ? target
      : path.dirname(target);
    await runTranscriptionFlow(resolvedAudio, outputDir);
    logger.info(`Done. Outputs saved to ${outputDir}`);
    return;
  }

  let meetingTitle = "Ad-hoc Meeting";
  let meetingId = `meeting-${Date.now()}`;
  let attendees: string[] = [];

  try {
    const meeting = await getCurrentMeeting();
    if (meeting) {
      meetingTitle = meeting.title;
      meetingId = meeting.id;
      attendees = meeting.attendees;
    } else {
      logger.warn("No active calendar event detected.");
    }
  } catch (error) {
    logger.warn(
      `Calendar lookup failed: ${(error as Error).message}. Continuing without metadata.`
    );
  }

  const baseOutputDir = process.env.OUTPUT_DIR || "recordings";
  await ensureDir(baseOutputDir);
  const runDir = await createRunDirectory(baseOutputDir, meetingTitle);

  logger.info(`Meeting title: ${meetingTitle}`);
  logger.info(`Meeting ID: ${meetingId}`);
  if (attendees.length) {
    logger.info(`Attendees: ${attendees.join(", ")}`);
  }

  const rawCapturePath = path.join(runDir, "raw_audio.m4a");
  const micCapturePath = path.join(runDir, "mic_audio.m4a");

  const metaPath = path.join(runDir, "capture_meta.json");
  const recorder = new Recorder();
  recorder.start(rawCapturePath, micCapturePath, metaPath);

  logger.info("Recording started.");
  await waitForStopSignal();

  const stopResult = await recorder.stop();
  if (stopResult.code && stopResult.code !== 0) {
    throw new Error(`Recorder exited with code ${stopResult.code}.`);
  }

  const shouldTranscribe = await promptYesNo(
    "Proceed with transcription now?"
  );
  if (!shouldTranscribe) {
    logger.info(`Recording saved to ${runDir}`);
    return;
  }

  const meta = await readCaptureMeta(metaPath);
  const micExists = await fileExists(micCapturePath);
  let mixedInputPath: string;
  if (meta?.isBuiltinSpeaker && micExists) {
    logger.info(
      "Detected built-in speakers; using microphone recording to avoid double capture."
    );
    mixedInputPath = micCapturePath;
  } else {
    mixedInputPath = await mixAudio(rawCapturePath, micCapturePath, runDir);
  }
  await runTranscriptionFlow(mixedInputPath, runDir);

  logger.info(`Done. Outputs saved to ${runDir}`);
};

main().catch((error) => {
  logger.error((error as Error).message);
  process.exit(1);
});
