"""The synthetic library. Nothing in it is real content.

The sizes follow the shelf and chapters the reader has to stay smooth with:
a shelf of many cards with artwork, one 170 KB chapter with diagrams, tables
and code, and audiobooks with several chapters.
"""
import os
import random
import struct
import zlib

BOOKS = 80
LONG_BOOK = "book-001"
AUDIO_BOOKS = ("book-002", "book-003")
AUDIO_CHAPTERS = 4
PUBLISHED = 30  # books that `publish` rewrites
NOUNS = (
    "buffer cache chapter clause compiler engine entropy fence garden index kernel "
    "layer ledger letter machine memory network ocean packet page pattern price "
    "protocol queue record replica river schedule signal storage stream surface "
    "system token tree vector window"
).split()
ADJECTIVES = "bounded careful dense durable early exact large late quiet sparse stable".split()
VERBS = "bounds changes copies delays explains follows joins measures moves reads splits".split()
TOPICS = "biology chemistry economics history logic music physics systems".split()


def sentence(rng):
    return (
        f"The {rng.choice(ADJECTIVES)} {rng.choice(NOUNS)} {rng.choice(VERBS)} "
        f"the {rng.choice(NOUNS)} in a {rng.choice(ADJECTIVES)} {rng.choice(NOUNS)}, "
        f"and the {rng.choice(NOUNS)} {rng.choice(VERBS)} the "
        f"{rng.choice(ADJECTIVES)} {rng.choice(NOUNS)}."
    )


def paragraph(rng, sentences=4):
    words = " ".join(sentence(rng) for _ in range(sentences))
    if rng.random() < 0.7:
        words += f" See `{rng.choice(NOUNS)}_{rng.choice(NOUNS)}()` and **{rng.choice(NOUNS)}**."
    return words


def diagram(rng, number):
    names = rng.sample(NOUNS, 9)
    lines = [f"  n{i}[{name} {number}]" for i, name in enumerate(names)]
    lines += [f"  n{i // 2} --> n{i}" for i in range(1, len(names))]
    return "```mermaid\nflowchart TD\n" + "\n".join(lines) + "\n```"


def long_chapter(rng, target=170_000):
    parts = ["# A long chapter"]
    size, section = 0, 0
    while size < target:
        section += 1
        block = [f"## Section {section}: {rng.choice(NOUNS)} and {rng.choice(NOUNS)}"]
        block += [paragraph(rng) for _ in range(5)]
        if section in (2, 6, 12, 20):
            block.append(diagram(rng, section))
        if section % 3 == 0:
            rows = "\n".join(
                f"| {rng.choice(NOUNS)} | {rng.randint(1, 999)} | {rng.choice(ADJECTIVES)} |"
                for _ in range(24)
            )
            block.append(f"| Name | Count | Kind |\n|---|---|---|\n{rows}")
        if section % 4 == 0:
            code = "\n".join(
                f"let {rng.choice(NOUNS)}_{i} = {rng.choice(NOUNS)}({rng.randint(1, 99)});"
                for i in range(20)
            )
            block.append(f"```rust\n{code}\n```")
        if section % 2 == 0:
            block.append("\n".join(f"- {sentence(rng)}" for _ in range(5)))
        text = "\n\n".join(block)
        size += len(text)
        parts.append(text)
    return "\n\n".join(parts) + "\n"


def short_chapter(rng, title):
    body = [f"# {title}"]
    for _ in range(4):
        body.append(f"## The {rng.choice(NOUNS)}")
        body += [paragraph(rng) for _ in range(3)]
    return "\n\n".join(body) + "\n"


def picture(width, height, seed):
    """A noisy gradient PNG, large enough that artwork costs real decoding."""
    rng = random.Random(seed)
    base = [rng.randint(30, 200) for _ in range(3)]
    noise = rng.getrandbits(8 * 4096).to_bytes(4096, "little")
    rows = bytearray()
    for y in range(height):
        rows.append(0)
        for x in range(width):
            grain = noise[(y * 67 + x) & 4095] >> 4
            rows += bytes(
                min(255, base[c] + (x * (c + 1) + y * (3 - c)) * 40 // width + grain)
                for c in range(3)
            )

    def chunk(kind, data):
        return (
            struct.pack(">I", len(data))
            + kind
            + data
            + struct.pack(">I", zlib.crc32(kind + data))
        )

    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", header)
        + chunk(b"IDAT", zlib.compress(bytes(rows), 6))
        + chunk(b"IEND", b"")
    )


def write(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    mode = "wb" if isinstance(data, bytes) else "w"
    with open(path, mode) as out:
        out.write(data)


def title_of(rng, number):
    words = f"{rng.choice(ADJECTIVES)} {rng.choice(NOUNS)} and {rng.choice(NOUNS)}"
    return f"{words.capitalize()} {number}"


def generate(root):
    """Write the library and its config; return the config path."""
    for number in range(1, BOOKS + 1):
        rng = random.Random(number)
        slug = f"book-{number:03d}"
        book = os.path.join(root, "books", slug)
        tags = [
            f"topic.{TOPICS[number % len(TOPICS)]}",
            "kind.guide" if number % 3 else "kind.reference",
            rng.choice(NOUNS),
        ]
        manifest = [
            f'slug = "{slug}"',
            f'title = "{title_of(rng, number)}"',
            'default_lang = "en"',
            f"tags = {tags!r}".replace("'", '"'),
            f'author = "Author {number % 11 + 1}"',
            "[langs.en]",
            'label = "English"',
        ]
        if slug != LONG_BOOK and slug not in AUDIO_BOOKS:
            manifest += ["[speech]", 'generation = "on_demand"']
        manifest.append("[renditions.text]")
        if slug in AUDIO_BOOKS:
            manifest += [
                "[renditions.audio]",
                "[renditions.audio.speech]",
                'voices = ["edge:en-US-AriaNeural", "edge:en-US-GuyNeural"]',
                'default_voice = "edge:en-US-AriaNeural"',
            ]
            for chapter in range(1, AUDIO_CHAPTERS + 1):
                lines = [f"# Spoken chapter {chapter}"]
                lines += [
                    " ".join(sentence(rng) for _ in range(6)) for _ in range(14)
                ]
                write(
                    os.path.join(book, "audio", "en", f"{chapter:02d}-chapter.spoken.md"),
                    "\n\n".join(lines) + "\n",
                )
        write(os.path.join(book, "book.toml"), "\n".join(manifest) + "\n")
        for chapter in range(1, 6):
            text = (
                long_chapter(rng)
                if slug == LONG_BOOK and chapter == 1
                else short_chapter(rng, f"Chapter {chapter} of {slug}")
            )
            write(os.path.join(book, "en", f"{chapter:02d}-chapter.md"), text)
        write(os.path.join(book, "cover.png"), picture(180, 270, number))
        write(os.path.join(book, "backdrop.png"), picture(480, 270, number + 1000))
    config = os.path.join(root, "liveview.toml")
    write(config, '[[shelf]]\npath = "books"\n')
    return config


def publish(root, revision):
    """Change one chapter in many books, as a content deploy does."""
    for number in range(BOOKS - PUBLISHED + 1, BOOKS + 1):
        path = os.path.join(root, "books", f"book-{number:03d}", "en", "01-chapter.md")
        with open(path, encoding="utf-8") as source:
            text = source.read().split("\n\nRevision ")[0].rstrip("\n")
        write(path, f"{text}\n\nRevision {revision} of this page.\n")
