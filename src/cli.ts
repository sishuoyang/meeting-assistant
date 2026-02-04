import dotenv from "dotenv";
import path from "node:path";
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

const main = async () => {
  logger.info("Meeting assistant starting up.");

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
  const normalizedAudioPath = path.join(runDir, "input_fixed.wav");

  const recorder = new Recorder();
  recorder.start(rawCapturePath, micCapturePath);

  logger.info("Recording started.");
  await waitForStopSignal();

  const stopResult = await recorder.stop();
  if (stopResult.code && stopResult.code !== 0) {
    throw new Error(`Recorder exited with code ${stopResult.code}.`);
  }

  const mixedInputPath = await mixAudio(rawCapturePath, micCapturePath, runDir);
  logger.info("Normalizing audio with ffmpeg...");
  await normalizeAudio(mixedInputPath, normalizedAudioPath);

  logger.info("Running WhisperX transcription...");
  await runTranscription(normalizedAudioPath, runDir);

  logger.info(`Done. Outputs saved to ${runDir}`);
};

main().catch((error) => {
  logger.error((error as Error).message);
  process.exit(1);
});
