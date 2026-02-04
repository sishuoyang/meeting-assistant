#!/usr/bin/env python3
import argparse
import json
import os

import torch
from torch.serialization import add_safe_globals, safe_globals
from omegaconf.listconfig import ListConfig
from omegaconf.base import ContainerMetadata
import typing
import whisperx


def build_transcript(segments):
    lines = []
    for segment in segments:
        start = segment.get("start", 0)
        end = segment.get("end", 0)
        speaker = segment.get("speaker", "SPEAKER")
        text = segment.get("text", "").strip()
        lines.append(f"[{start:.2f}-{end:.2f}] {speaker}: {text}")
    return "\n".join(lines)


def main():
    parser = argparse.ArgumentParser(description="WhisperX transcription bridge.")
    parser.add_argument("--audio", required=True, help="Path to input WAV file.")
    parser.add_argument(
        "--output_dir", default="output", help="Directory to write transcript files."
    )
    parser.add_argument("--hf_token", default=None, help="HuggingFace token for diarization.")
    parser.add_argument("--model", default="large-v2", help="Whisper model name.")
    args = parser.parse_args()

    safe_types = [ListConfig, ContainerMetadata, typing.Any, list, dict, tuple, set]
    add_safe_globals(safe_types)

    device = "cuda" if torch.cuda.is_available() else "cpu"
    compute_type = "float16" if device == "cuda" else "int8"

    audio = whisperx.load_audio(args.audio)
    with safe_globals(safe_types):
        model = whisperx.load_model(args.model, device, compute_type=compute_type)
    result = model.transcribe(audio)

    align_model, metadata = whisperx.load_align_model(
        language_code=result["language"], device=device
    )
    result = whisperx.align(result["segments"], align_model, metadata, audio, device)

    if args.hf_token:
        diarize_model = whisperx.DiarizationPipeline(
            use_auth_token=args.hf_token, device=device
        )
        diarize_segments = diarize_model(audio)
        result = whisperx.assign_word_speakers(diarize_segments, result)

    os.makedirs(args.output_dir, exist_ok=True)
    json_path = os.path.join(args.output_dir, "segments.json")
    txt_path = os.path.join(args.output_dir, "transcript.txt")

    with open(json_path, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=2)

    transcript = build_transcript(result.get("segments", []))
    with open(txt_path, "w", encoding="utf-8") as f:
        f.write(transcript)

    print(f"Wrote {json_path}")
    print(f"Wrote {txt_path}")


if __name__ == "__main__":
    main()
