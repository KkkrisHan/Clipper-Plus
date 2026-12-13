"""Run the installed speaker diarization pipeline offline on a local audio file."""

import argparse
import math
import os
from pathlib import Path
import sys
from time import perf_counter

PROJECT_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(PROJECT_ROOT / "setup"))
from load_diarization import load_diarization


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("audio", nargs="?", type=Path,
                        default=PROJECT_ROOT / "discussion_two_speakers.wav")
    args = parser.parse_args()
    if not args.audio.is_file():
        parser.error(f"Audio file not found: {args.audio}")

    os.environ["HF_HUB_OFFLINE"] = "1"
    diarize = load_diarization()
    start = perf_counter()
    output = diarize(str(args.audio))
    elapsed = perf_counter() - start

    tracks = list(output.speaker_diarization.itertracks(yield_label=True))
    if not tracks:
        raise SystemExit("Diarization returned no speaker intervals.")
    print("start (s)\tend (s)\tspeaker")
    for turn, _, speaker in tracks:
        if not (0 <= turn.start < turn.end and math.isfinite(turn.end) and speaker):
            raise SystemExit(f"Invalid speaker interval: {turn} {speaker}")
        print(f"{turn.start:.3f}\t{turn.end:.3f}\t{speaker}")
    print(f"{len(tracks)} intervals from {len(output.speaker_diarization.labels())} speakers")
    print(f"CPU inference time: {elapsed:.3f} s")


if __name__ == "__main__":
    main()
