import fs from "node:fs/promises";
import path from "node:path";
import readline from "node:readline/promises";
import { google } from "googleapis";
import type { OAuth2Client } from "google-auth-library";
import { logger } from "./utils/logger.js";

const SCOPES = ["https://www.googleapis.com/auth/calendar.readonly"];

const getCredentialsPath = () =>
  process.env.GOOGLE_CREDENTIALS_PATH || "credentials.json";

const getTokenPath = () => process.env.GOOGLE_TOKEN_PATH || "token.json";

const loadCredentials = async () => {
  const credentialsPath = getCredentialsPath();
  const data = await fs.readFile(credentialsPath, "utf-8");
  return JSON.parse(data) as {
    installed?: { client_id: string; client_secret: string; redirect_uris: string[] };
    web?: { client_id: string; client_secret: string; redirect_uris: string[] };
  };
};

const saveToken = async (token: object) => {
  const tokenPath = getTokenPath();
  await fs.writeFile(tokenPath, JSON.stringify(token, null, 2));
};

const loadToken = async () => {
  const tokenPath = getTokenPath();
  const data = await fs.readFile(tokenPath, "utf-8");
  return JSON.parse(data);
};

const authorize = async (): Promise<OAuth2Client> => {
  const credentials = await loadCredentials();
  const config = credentials.installed || credentials.web;
  if (!config) {
    throw new Error("Invalid credentials.json format.");
  }

  const { client_id, client_secret, redirect_uris } = config;
  const oAuth2Client = new google.auth.OAuth2(
    client_id,
    client_secret,
    redirect_uris[0]
  );

  try {
    const token = await loadToken();
    oAuth2Client.setCredentials(token);
    return oAuth2Client;
  } catch {
    const authUrl = oAuth2Client.generateAuthUrl({
      access_type: "offline",
      scope: SCOPES,
    });

    logger.info("Authorize this app by visiting the URL below:");
    console.log(authUrl);

    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });

    const code = await rl.question("Enter the code from that page here: ");
    rl.close();

    const tokenResponse = await oAuth2Client.getToken(code.trim());
    oAuth2Client.setCredentials(tokenResponse.tokens);
    await saveToken(tokenResponse.tokens);
    logger.info("Token stored to token.json");
    return oAuth2Client;
  }
};

export type MeetingContext = {
  id: string;
  title: string;
  attendees: string[];
};

export const getCurrentMeeting = async (): Promise<MeetingContext | null> => {
  const auth = await authorize();
  const calendar = google.calendar({ version: "v3", auth });
  const now = new Date();
  const calendarId = process.env.CALENDAR_ID || "primary";

  const windowStart = new Date(now.getTime() - 60 * 60 * 1000);
  const windowEnd = new Date(now.getTime() + 60 * 60 * 1000);

  const res = await calendar.events.list({
    calendarId,
    timeMin: windowStart.toISOString(),
    timeMax: windowEnd.toISOString(),
    maxResults: 5,
    singleEvents: true,
    orderBy: "startTime",
  });

  const events = res.data.items ?? [];
  const current = events.find((event) => {
    const start = event.start?.dateTime || event.start?.date;
    const end = event.end?.dateTime || event.end?.date;
    if (!start || !end) {
      return false;
    }
    const startTime = new Date(start);
    const endTime = new Date(end);
    return startTime <= now && endTime >= now;
  });

  if (!current) {
    return null;
  }

  const attendees =
    current.attendees?.map((attendee) => attendee.displayName || attendee.email || "") ??
    [];

  return {
    id: current.id || `meeting-${Date.now()}`,
    title: current.summary || "Untitled Meeting",
    attendees: attendees.filter(Boolean),
  };
};
