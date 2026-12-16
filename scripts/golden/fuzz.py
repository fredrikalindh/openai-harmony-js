"""Generate a seeded differential fuzz corpus from upstream openai_harmony.

Builds random conversations and random completion token streams, runs them through upstream,
and writes test/fuzz/corpus.jsonl in the golden case format (test/golden/run.ts replays it).

    python scripts/golden/fuzz.py            # write the corpus
    python scripts/golden/fuzz.py --check    # fail if the committed corpus differs

Inputs avoid the differences this package records on purpose: recipient "all" (U03), integral
floats (L01), integer-like property keys (L02), `role:name` headers (U02), and non-strict
streams that hold more than one message or end inside a header (U05, U06). Streams where upstream
reads a lone `<|constrain|>` header part as the recipient (U10) or meets an unknown id inside
message content (U12) are left out after recording.

Unknown header names stay in: upstream raises "Unknown role" on some, which this package fixes
(U01); the replay checks those cases up to that step and that the package reads the header as a
tool author.
"""

from __future__ import annotations

import argparse
import json
import random
import sys
from importlib.metadata import version
from typing import Any, Callable

import openai_harmony as h
from upstream_cases import REPO_ROOT, classify, snapshot, to_json, write_or_check

CORPUS_FILE = REPO_ROOT / "test" / "fuzz" / "corpus.jsonl"
SEED = 20261215
RENDER_CASES = 120
STREAM_CASES = 160
MAX_STREAM_TOKENS = 28

ENC = h.load_harmony_encoding(h.HarmonyEncodingName.HARMONY_GPT_OSS)
SPECIAL = {
    name: ENC.encode(f"<|{name}|>", allowed_special="all")[0]
    for name in ["start", "message", "end", "return", "call", "channel", "constrain"]
}
STOPS = [SPECIAL["end"], SPECIAL["return"], SPECIAL["call"]]
BYTE_TOKEN: dict[int, int] = {}
for _token in range(1024):
    _raw = bytes(ENC._inner.decode_bytes([_token]))  # the Python wrapper has no decode_bytes
    if len(_raw) == 1:
        BYTE_TOKEN.setdefault(_raw[0], _token)

TEXT_PIECES = [
    "hello", " ", "  ", "\n", "\r\n", "\t", "x", "42", "é", "東京", "🦜", "a\u0301", "\u3000",
    "\u2028", "\u00a0", '{"k": 1}', "<|end|>", "<|message|>", "<|channel|>", "to=", ":", "//",
    "Line one.\nLine two.", "trailing\n", "\r", "<", "functions.x",
]
# Header words never contain ":", so no `role:name` header appears (U02).
HEADER_WORDS = [
    "user", "assistant", "system", "developer", "tool", "functions.get_weather", "browser.search",
    "python", "analysis", "final", "commentary", "json", "to=assistant", "to=functions.f",
    "to=browser.search", "x", "é", "<|constrain|>json",
]
HEADER_SPACES = [" ", "  ", "\t", "\n", "\u3000", "\u00a0", "\u000b", "\u0085", ""]
# Pieces of "é", "€" and "🦜", plus bytes that never start or never continue a UTF-8 character.
CONTENT_BYTES = [
    0x41, 0x20, 0xC3, 0xA9, 0xE2, 0x82, 0xAC, 0xF0, 0x9F, 0xA6, 0x9C,
    0xFF, 0xC0, 0xED, 0xA0, 0x80, 0xF4, 0x90,
]
UNKNOWN_TOKEN = 300_000  # beyond the vocabulary


def record(case: dict[str, Any], call: Callable[[], Any]) -> None:
    """Stores the call's result in the case, or its error and error kind."""
    try:
        result = call()
    except Exception as error:  # noqa: BLE001 - every upstream failure is recorded
        kind = classify(error)
        if kind is None:
            raise RuntimeError(f"unclassified upstream error, add it to ERROR_KINDS: {error}") from error
        case["error"] = str(error)
        case["error_kind"] = kind
        return
    if result is not None:
        case["result"] = to_json(result)


def text(r: random.Random, low: int = 0, high: int = 5) -> str:
    return "".join(r.choice(TEXT_PIECES) for _ in range(r.randint(low, high)))


def key(r: random.Random) -> str:
    # No integer-like keys: JS objects reorder them (L02).
    return r.choice(["a", "b", "city", "unit", "count", "q", "x_y", "nested", "é", "Z"])


def number(r: random.Random) -> int | float:
    # Integers or halves, never integral floats like 2.0, which JS cannot tell from 2 (L01).
    return r.randint(-5, 100) if r.random() < 0.6 else r.randint(-50, 50) + 0.5


def schema(r: random.Random, depth: int = 0) -> dict[str, Any]:
    kind = r.choice(["string", "number", "integer", "boolean", "array", "object", "oneOf", "list"])
    if depth >= 2 and kind in ("array", "object", "oneOf"):
        kind = "string"
    out: dict[str, Any]
    if kind == "string":
        out = {"type": "string"}
        if r.random() < 0.3:
            out["enum"] = [text(r, 1, 2) for _ in range(r.randint(1, 3))]
        if r.random() < 0.3:
            out["default"] = r.choice(out.get("enum", [text(r, 0, 2)]))
    elif kind in ("number", "integer"):
        out = {"type": kind}
        if r.random() < 0.4:
            out["default"] = number(r)
    elif kind == "boolean":
        out = {"type": "boolean"}
    elif kind == "array":
        out = {"type": "array"}
        if r.random() < 0.7:
            out["items"] = schema(r, depth + 1)
        if r.random() < 0.2:
            out["default"] = [number(r), text(r, 1, 1)]
    elif kind == "object":
        properties = {key(r): schema(r, depth + 1) for _ in range(r.randint(0, 4))}
        out = {"type": "object", "properties": properties}
        if properties and r.random() < 0.6:
            out["required"] = r.sample(sorted(properties), r.randint(1, len(properties)))
    elif kind == "oneOf":
        out = {"oneOf": [schema(r, depth + 1) for _ in range(r.randint(1, 3))]}
    else:
        out = {"type": r.sample(["string", "integer", "null", "number"], r.randint(1, 3))}
    if r.random() < 0.3:
        out["description"] = text(r, 1, 3)
    if r.random() < 0.15:
        out["title"] = text(r, 1, 3)
    if r.random() < 0.15:
        out["nullable"] = True
    if r.random() < 0.1:
        out["examples"] = [text(r, 1, 2)]
    return out


def tools(r: random.Random) -> list[h.ToolDescription]:
    return [
        h.ToolDescription.new(f"t{i}", text(r, 0, 3), schema(r) if r.random() < 0.8 else None)
        for i in range(r.randint(1, 3))
    ]


def system_content(r: random.Random) -> h.SystemContent:
    content = h.SystemContent.new()
    if r.random() < 0.5:
        content = content.with_reasoning_effort(r.choice(list(h.ReasoningEffort)))
    if r.random() < 0.5:
        content = content.with_conversation_start_date(text(r, 1, 2))
    if r.random() < 0.3:
        content = content.with_browser_tool()
    if r.random() < 0.3:
        content = content.with_python_tool()
    if r.random() < 0.2:
        content = content.with_required_channels([text(r, 1, 1) for _ in range(r.randint(0, 3))])
    return content


def developer_content(r: random.Random) -> h.DeveloperContent:
    content = h.DeveloperContent.new()
    if r.random() < 0.7:
        content = content.with_instructions(text(r, 0, 4))
    if r.random() < 0.7:
        content = content.with_function_tools(tools(r))
    return content


def message(r: random.Random) -> h.Message:
    roll = r.random()
    if roll < 0.1:
        role = h.Role.SYSTEM if r.random() < 0.85 else h.Role.USER
        msg = h.Message.from_role_and_content(role, system_content(r))
    elif roll < 0.2:
        role = h.Role.DEVELOPER if r.random() < 0.85 else h.Role.ASSISTANT
        msg = h.Message.from_role_and_content(role, developer_content(r))
    else:
        role = r.choice([h.Role.USER, h.Role.ASSISTANT, h.Role.ASSISTANT, h.Role.TOOL])
        name = r.choice([None, "functions.get_weather", "browser.search", "bob", text(r, 1, 2)])
        if role == h.Role.TOOL and name is None and r.random() < 0.8:
            name = "functions.x"
        msg = h.Message.from_author_and_content(h.Author(role=role, name=name), text(r))
    if r.random() < 0.6:
        msg = msg.with_channel(r.choice(["analysis", "final", "commentary", text(r, 1, 2)]))
    if r.random() < 0.3:
        # The pools never spell "all", which this package renders differently (U03).
        msg = msg.with_recipient(
            r.choice(["functions.get_weather", "assistant", "browser.search", text(r, 1, 2)])
        )
    if r.random() < 0.2:
        msg = msg.with_content_type(
            r.choice(["<|constrain|>json", "json", "<|constrain|>", text(r, 1, 1)])
        )
    return msg


def render_case(r: random.Random) -> dict[str, Any]:
    conversation = h.Conversation.from_messages([message(r) for _ in range(r.randint(1, 6))])
    method = r.choice(
        ["render_conversation", "render_conversation_for_completion", "render_conversation_for_training"]
    )
    config = {"auto_drop_analysis": r.random() < 0.7}
    args: dict[str, Any] = {"conversation": to_json(conversation)}
    call_args: list[Any] = [conversation]
    if method == "render_conversation_for_completion":
        role = r.choice(list(h.Role))
        args["next_turn_role"] = role.value
        call_args.append(role)
    args["config"] = config
    case: dict[str, Any] = {"kind": "call", "method": method, "args": args}
    record(case, lambda: getattr(ENC, method)(*call_args, config=h.RenderConversationConfig(**config)))
    return case


def header_text(r: random.Random) -> str:
    out = ""
    for _ in range(r.randint(0, 4)):
        word = r.choice(HEADER_WORDS)
        out += word if r.random() < 0.15 else r.choice(HEADER_SPACES) + word
    return out


def ordinary(text_value: str) -> list[int]:
    """Tokens for text, with special-token text read as ordinary text."""
    return ENC.encode(text_value, disallowed_special=())


def segment(r: random.Random) -> list[int]:
    roll = r.random()
    if roll < 0.3:
        return [r.choice(list(SPECIAL.values()))]
    if roll < 0.55:
        return ENC.encode(header_text(r), allowed_special="all")
    if roll < 0.8:
        return ordinary(text(r, 1, 3))
    if roll < 0.97:
        return [BYTE_TOKEN[r.choice(CONTENT_BYTES)]]
    return [UNKNOWN_TOKEN]


def well_formed(r: random.Random) -> list[int]:
    tokens = [SPECIAL["start"], *ENC.encode(header_text(r), allowed_special="all")]
    if r.random() < 0.5:
        tokens += [SPECIAL["channel"], *ordinary(r.choice(["analysis", "final", "commentary"]))]
    tokens.append(SPECIAL["message"])
    for _ in range(r.randint(0, 3)):
        tokens += segment(r) if r.random() < 0.3 else ordinary(text(r, 1, 3))
    return [*tokens, r.choice(STOPS)]


def stream_cases(r: random.Random) -> tuple[dict[str, Any], dict[str, Any]] | None:
    """One token stream, recorded step by step through StreamableParser and as one parse call."""
    strict = r.random() < 0.75
    if strict:
        role = r.choice([None, h.Role.ASSISTANT, h.Role.USER, h.Role.TOOL])
        tokens: list[int] = []
        target = r.randint(4, 24)
        while len(tokens) < target:
            tokens += well_formed(r) if r.random() < 0.5 else segment(r)
        tokens = tokens[:MAX_STREAM_TOKENS]
    else:
        # One message after the given role's header, ending in a stop token (U05, U06 avoided).
        role = h.Role.ASSISTANT
        tokens = ordinary(header_text(r))
        if r.random() < 0.6:
            tokens = [SPECIAL["channel"], *ordinary(r.choice(["final", "analysis"])), *tokens]
        if r.random() < 0.4:
            tokens += [SPECIAL["message"], *ordinary(text(r, 1, 2))]
        tokens.append(r.choice(STOPS))
    role_json = to_json(role)

    parser = h.StreamableParser(ENC, role, strict=strict)

    def step_once(token: int | str) -> None:
        if token == "eos":
            parser.process_eos()
        else:
            parser.process(token)

    steps: list[dict[str, Any]] = []
    for token in [*tokens, "eos"]:
        step: dict[str, Any] = {"token": token}
        steps.append(step)
        record(step, lambda: step_once(token))
        step["snapshot"] = snapshot(parser)
        if "error" in step:
            break
    stream = {
        "kind": "stream",
        "role": role_json,
        "strict": strict,
        "steps": steps,
        "messages": to_json(parser.messages),
    }
    parse: dict[str, Any] = {
        "kind": "call",
        "method": "parse_messages_from_completion_tokens",
        "args": {"tokens": tokens, "role": role_json, "strict": strict},
    }
    record(parse, lambda: ENC.parse_messages_from_completion_tokens(tokens, role, strict=strict))
    if reads_lone_constrain_as_recipient(steps) or meets_unknown_id_in_content(steps, role):
        return None
    return stream, parse


# Checked after recording, so the random draws and every other case stay the same.
def reads_lone_constrain_as_recipient(steps: list[dict[str, Any]]) -> bool:
    """Upstream read a lone `<|constrain|>` header part as the recipient (fixed here as U10)."""
    return any(
        (step["snapshot"]["current_recipient"] or "").startswith("<|constrain|>")
        and step["snapshot"]["current_content_type"] is None
        for step in steps
    )


def meets_unknown_id_in_content(steps: list[dict[str, Any]], role: h.Role | None) -> bool:
    """An unknown id arrived inside message content (fixed here as U12)."""
    state = "ExpectStart" if role is None else "Header"
    for step in steps:
        if step["token"] == UNKNOWN_TOKEN and state == "Content":
            return True
        state = step["snapshot"]["state"]
    return False


def build() -> str:
    r = random.Random(SEED)
    cases: list[dict[str, Any]] = []
    for i in range(RENDER_CASES):
        cases.append({"id": f"fuzz::render::{i}", **render_case(r)})
    for i in range(STREAM_CASES):
        pair = stream_cases(r)
        if pair is not None:
            stream, parse = pair
            cases.append({"id": f"fuzz::stream::{i}", **stream})
            cases.append({"id": f"fuzz::parse::{i}", **parse})
    header = {"fuzz": {"seed": SEED, "package": f"openai-harmony=={version('openai-harmony')}"}}
    return "\n".join(
        json.dumps(item, ensure_ascii=False, separators=(",", ":")) for item in [header, *cases]
    ) + "\n"


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true", help="fail if the committed corpus differs")
    return write_or_check(CORPUS_FILE, build(), parser.parse_args().check)


if __name__ == "__main__":
    sys.exit(main())
