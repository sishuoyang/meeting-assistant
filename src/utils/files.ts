import fs from "node:fs/promises";
import path from "node:path";

export const ensureDir = async (dirPath: string) => {
  await fs.mkdir(dirPath, { recursive: true });
};

export const sanitizeFilename = (value: string) => {
  return value
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 80);
};

export const createRunDirectory = async (
  baseDir: string,
  meetingLabel: string
) => {
  const timestamp = new Date()
    .toISOString()
    .replace(/[:.]/g, "-")
    .replace("T", "_")
    .replace("Z", "");
  const safeLabel = sanitizeFilename(meetingLabel || "meeting");
  const folderName = `${timestamp}_${safeLabel}`;
  const outputDir = path.join(baseDir, folderName);
  await ensureDir(outputDir);
  return outputDir;
};
