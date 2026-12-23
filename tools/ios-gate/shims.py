#!/usr/bin/env python3
"""Command-line stand-ins for the two programs the LiveView server calls.

`shims.py tts ...` answers like the edge-tts CLI with silent MP3 frames whose
length follows the text. `shims.py ffmpeg ...` answers the one transcode the
server asks for, MP3 on stdin to a CAF file, by repackaging the frames. The
gate writes small wrapper scripts for both, so neither edge-tts nor ffmpeg has
to be installed.
"""
import struct
import sys

FRAME_BYTES = 144  # 24 kHz, 48 kbit/s, mono MPEG-2 Layer III
FRAME_SAMPLES = 576
SAMPLE_RATE = 24000
FRAME = b"\xff\xf3\x64\xc0" + bytes(FRAME_BYTES - 4)
MS_PER_CHARACTER = 55


def speech(text):
    """Silent MP3 that lasts about as long as reading `text` aloud."""
    milliseconds = max(700, len(text) * MS_PER_CHARACTER)
    return FRAME * (milliseconds * SAMPLE_RATE // (FRAME_SAMPLES * 1000))


def variable_length(number):
    """A CAF packet-table integer: base 128, high bit on all but the last."""
    out = [number & 0x7F]
    number >>= 7
    while number:
        out.append(0x80 | (number & 0x7F))
        number >>= 7
    return bytes(reversed(out))


def caf(mp3):
    """Package constant-size MP3 frames as CAF, with a packet table."""
    if not mp3 or len(mp3) % FRAME_BYTES or mp3[:4] != FRAME[:4]:
        raise ValueError("expected the silent frames that `tts` writes")
    packets = len(mp3) // FRAME_BYTES
    table = struct.pack(">qqii", packets, packets * FRAME_SAMPLES, 0, 0)
    table += variable_length(FRAME_BYTES) * packets
    description = struct.pack(
        ">d4sIIIII", float(SAMPLE_RATE), b".mp3", 0, 0, FRAME_SAMPLES, 1, 0
    )

    def chunk(kind, body):
        return kind + struct.pack(">q", len(body)) + body

    return (
        b"caff\x00\x01\x00\x00"
        + chunk(b"desc", description)
        + chunk(b"chan", struct.pack(">III", 0x00640001, 0, 0))  # mono
        + chunk(b"data", b"\x00\x00\x00\x00" + mp3)
        + chunk(b"pakt", table)
    )


def main(argv):
    if argv[0] == "tts":
        text = next(a[len("--text="):] for a in argv if a.startswith("--text="))
        with open(argv[argv.index("--write-media") + 1], "wb") as out:
            out.write(speech(text))
        return 0
    if argv[0] == "ffmpeg":
        if "pipe:0" not in argv:
            print("only MP3 on stdin is supported", file=sys.stderr)
            return 1
        with open(argv[-1], "wb") as out:
            out.write(caf(sys.stdin.buffer.read()))
        return 0
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
