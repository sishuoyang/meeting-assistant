# Meeting Assistant (Local MVP)

A CLI-driven, local-first tool that syncs with Google Calendar, records system audio,
and produces diarized transcripts using WhisperX.

## Features

- Pulls the active meeting title and attendees from Google Calendar.
- Records macOS system audio and microphone audio.
- Normalizes audio with `ffmpeg` for best ASR results.
- Generates diarized transcripts using WhisperX (with optional HuggingFace token).

## Getting Started

### Prerequisites

- Node.js 20+
- Python 3.10+
- `ffmpeg` available in your `PATH`
- macOS 12.3+ (ScreenCaptureKit + AVFoundation)
- A Google Cloud project with the Calendar API enabled
- (Optional) HuggingFace token with access to pyannote models for diarization

### Prepare prerequisites

#### System audio + microphone capture (Swift)

1. This project uses a Swift script (`scripts/record.swift`) that wraps
   Apple's ScreenCaptureKit APIs to capture system audio and AVFoundation to
   capture microphone audio.
2. Grant Screen Recording permissions to your terminal app in:
   System Settings → Privacy & Security → Screen Recording.
3. Grant Microphone permissions to your terminal app in:
   System Settings → Privacy & Security → Microphone.

#### Google Calendar API (OAuth)

1. Go to Google Cloud Console and create or select a project.
2. Enable the Google Calendar API for that project.
3. Configure the OAuth consent screen (External is fine for personal use).
4. Create OAuth Client ID credentials of type **Desktop App**.
5. Download the credentials JSON and save it as `credentials.json` in the repo root.

#### HuggingFace token (for diarization)

1. Create a HuggingFace account and generate an access token.
2. Accept the model terms for:
   - `pyannote/segmentation-3.0`
   - `pyannote/speaker-diarization-3.1`
3. Add the token to your `.env` as `HF_TOKEN`.

### 1) Install Node dependencies

```bash
npm install
```

### 2) Set up Google Calendar credentials

1. Enable the Google Calendar API in your Google Cloud project.
2. Create OAuth Desktop credentials.
3. Download the credentials JSON and save it as `credentials.json` in the repo root.

### 3) Configure environment variables

Copy the example env file and edit as needed:

```bash
cp .env.example .env
```

Key values:

- `HF_TOKEN`: HuggingFace token (required for diarization).
- `CALENDAR_ID`: Calendar to query (default: `primary`).
- `GOOGLE_CREDENTIALS_PATH`: Path to `credentials.json`.
- `GOOGLE_TOKEN_PATH`: Path to store OAuth tokens.
- `OUTPUT_DIR`: Output directory for recordings and transcripts.
- `CAPTURE_MIC`: Set to `true` to include microphone audio in recordings (default).
- `PYTHON_BIN`: Override python binary (e.g. `.venv/bin/python`).
- `MIX_SYSTEM_GAIN`: Gain for system audio when mixing (default `1.0`).
- `MIX_MIC_GAIN`: Gain for mic audio when mixing (default `0.6`).
- `MIX_TARGET_LUFS`: Target loudness for auto-leveling (default `-16`).
- `MIX_TRUE_PEAK`: True peak limit for auto-leveling (default `-1.5`).
- `MIX_LRA`: Loudness range for auto-leveling (default `11`).

### 4) Set up WhisperX (Python)

Create a virtual environment and install WhisperX:

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install whisperx
```

### 5) Build the CLI

```bash
npm run build
```

### 6) Run the assistant

```bash
npm start
```

Type `stop` (or `s`) to stop recording. The assistant will ask whether to
proceed with transcription or just save the audio files.

### 7) Transcribe later

You can run transcription on a saved recording folder or audio file:

```bash
npm start -- --transcribe recordings/<run-folder>
```

Or target a specific audio file:

```bash
npm start -- --transcribe recordings/<run-folder>/raw_audio.m4a
```

## Output Files

Each run produces a timestamped folder under `OUTPUT_DIR` containing:

- `raw_audio.m4a`: Raw system audio recording
- `mic_audio.m4a`: Raw microphone recording (when enabled)
- `mixed_audio.m4a`: System + mic mix (when both exist)
- `capture_meta.json`: Detected audio output device metadata
- `input_fixed.wav`: 16 kHz mono WAV for ASR
- `segments.json`: WhisperX output with alignment and diarization
- `transcript.txt`: Human-readable transcript

## Project Layout

```
.
├── bin/                # CLI entrypoint
├── scripts/            # Python WhisperX bridge
├── src/
│   ├── calendar.ts     # Google Calendar OAuth & event fetching
│   ├── recorder.ts     # Swift recorder wrapper
│   ├── processor.ts    # ffmpeg & WhisperX subprocesses
│   └── utils/          # Logger and file helpers
├── run_whisperx.py     # WhisperX CLI wrapper (monkey-patched torch.load)
├── .env.example
├── package.json
└── README.md
```

## Notes

- Diarization requires a valid `HF_TOKEN` with access to pyannote models.
- When output is built-in speakers, the pipeline skips mixing and uses
  `mic_audio.m4a` to avoid double capture from speaker bleed.
- Audio capture is macOS-only due to ScreenCaptureKit/AVFoundation.
