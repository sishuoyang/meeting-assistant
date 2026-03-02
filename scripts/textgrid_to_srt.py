#!/usr/bin/env python3
import argparse
import re
from pathlib import Path


def _extract_quoted_value(line: str) -> str:
    match = re.search(r'"(.*)"', line)
    if not match:
        return ""
    value = match.group(1)
    return value.replace('""', '"')


def _parse_float(line: str) -> float:
    try:
        return float(line.split("=", 1)[1].strip())
    except Exception:
        return 0.0


def parse_textgrid(path: Path):
    tiers = []
    current_tier = None
    current_interval = None

    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if line.startswith("item ["):
            if current_interval is not None and current_tier is not None:
                current_tier["intervals"].append(current_interval)
                current_interval = None
            if current_tier is not None:
                tiers.append(current_tier)
            current_tier = {"class": None, "name": None, "intervals": []}
        elif current_tier is not None:
            if line.startswith("class ="):
                current_tier["class"] = _extract_quoted_value(line)
            elif line.startswith("name ="):
                current_tier["name"] = _extract_quoted_value(line)
            elif line.startswith("intervals ["):
                if current_interval is not None:
                    current_tier["intervals"].append(current_interval)
                current_interval = {"xmin": None, "xmax": None, "text": ""}
            elif current_interval is not None:
                if line.startswith("xmin ="):
                    current_interval["xmin"] = _parse_float(line)
                elif line.startswith("xmax ="):
                    current_interval["xmax"] = _parse_float(line)
                elif line.startswith("text ="):
                    current_interval["text"] = _extract_quoted_value(line)

    if current_interval is not None and current_tier is not None:
        current_tier["intervals"].append(current_interval)
    if current_tier is not None:
        tiers.append(current_tier)

    return tiers


def choose_interval_tier(tiers, tier_name: str | None):
    interval_tiers = [t for t in tiers if t.get("class") == "IntervalTier"]
    if tier_name:
        for tier in interval_tiers:
            if tier.get("name") == tier_name:
                return tier
        raise ValueError(f'Interval tier "{tier_name}" not found.')
    if interval_tiers:
        return interval_tiers[0]
    raise ValueError("No IntervalTier found in TextGrid.")


def format_timestamp(seconds: float) -> str:
    total_ms = int(round(seconds * 1000))
    hours, remainder = divmod(total_ms, 3600000)
    minutes, remainder = divmod(remainder, 60000)
    secs, ms = divmod(remainder, 1000)
    return f"{hours:02d}:{minutes:02d}:{secs:02d},{ms:03d}"


def write_srt(intervals, output_path: Path):
    blocks = []
    index = 1
    for interval in intervals:
        text = (interval.get("text") or "").strip()
        if not text:
            continue
        start = interval.get("xmin")
        end = interval.get("xmax")
        if start is None or end is None or end <= start:
            continue
        blocks.append(
            "\n".join(
                [
                    str(index),
                    f"{format_timestamp(start)} --> {format_timestamp(end)}",
                    text,
                ]
            )
        )
        index += 1

    output_path.write_text("\n\n".join(blocks) + "\n", encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(
        description="Convert Praat TextGrid IntervalTier to SRT."
    )
    parser.add_argument("input", type=Path, help="Input TextGrid file")
    parser.add_argument("output", type=Path, help="Output SRT file")
    parser.add_argument(
        "--tier",
        dest="tier_name",
        default=None,
        help="Interval tier name (defaults to first IntervalTier)",
    )
    args = parser.parse_args()

    tiers = parse_textgrid(args.input)
    tier = choose_interval_tier(tiers, args.tier_name)
    write_srt(tier.get("intervals", []), args.output)


if __name__ == "__main__":
    main()
