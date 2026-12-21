"""Scenarios recorded in addition to upstream's own test suite.

These only exercise upstream; the recorder captures inputs and outputs, including
upstream errors. Behaviors listed as divergences in parity/divergences.json are
recorded as upstream does them, and the JS side marks those cases as divergent.
"""

from __future__ import annotations

import random
import string

import pytest
from openai_harmony import (
    Author,
    Conversation,
    DeveloperContent,
    HarmonyEncodingName,
    Message,
    ReasoningEffort,
    RenderConversationConfig,
    RenderOptions,
    Role,
    StreamableParser,
    SystemContent,
    TextContent,
    ToolDescription,
    ToolNamespaceConfig,
    load_harmony_encoding,
)

ENC = load_harmony_encoding(HarmonyEncodingName.HARMONY_GPT_OSS)


def try_call(fn, *args, **kwargs):
    """Upstream errors are recorded by the plugin; the scenario carries on."""
    try:
        return fn(*args, **kwargs)
    except Exception:
        return None


def stream(tokens, role=None, strict=True, eos=True):
    parser = StreamableParser(ENC, role, strict=strict)
    try:
        for token in tokens:
            parser.process(token)
        if eos:
            parser.process_eos()
    except Exception:
        pass
    return parser


def text_tokens(text):
    return ENC.encode(text, allowed_special="all")


def test_tool_result_message_round_trip():
    msg = (
        Message.from_author_and_content(
            Author.new(Role.TOOL, "functions.get_weather"), '{"temperature": 20}'
        )
        .with_recipient("assistant")
        .with_channel("commentary")
    )
    tokens = ENC.render(msg)
    try_call(ENC.parse_messages_from_completion_tokens, tokens, None)


def test_divergence_tool_message_without_recipient():  # U01
    msg = Message.from_author_and_content(Author.new(Role.TOOL, "functions.x"), "result")
    try_call(ENC.parse_messages_from_completion_tokens, ENC.render(msg), None)


def test_divergence_named_user_author():  # U02
    msg = Message.from_author_and_content(Author.new(Role.USER, "bob"), "hi")
    try_call(ENC.parse_messages_from_completion_tokens, ENC.render(msg), None)


def test_divergence_recipient_all():  # U03
    ENC.render(Message.from_role_and_content(Role.ASSISTANT, "hello everyone").with_recipient("all"))


def test_auto_drop_analysis_across_three_turns():  # U04, matched on purpose
    m = Message.from_role_and_content
    convo = Conversation.from_messages(
        [
            m(Role.USER, "q1"),
            m(Role.ASSISTANT, "a1").with_channel("analysis"),
            m(Role.ASSISTANT, "f1").with_channel("final"),
            m(Role.USER, "q2"),
            m(Role.ASSISTANT, "a2").with_channel("analysis"),
            m(Role.ASSISTANT, "f2").with_channel("final"),
            m(Role.USER, "q3"),
            m(Role.ASSISTANT, "a3").with_channel("analysis"),
            m(Role.ASSISTANT, "f3").with_channel("final"),
        ]
    )
    ENC.render_conversation(convo)
    ENC.render_conversation(convo, RenderConversationConfig(auto_drop_analysis=False))
    ENC.render_conversation_for_completion(convo, Role.ASSISTANT)
    ENC.render_conversation_for_training(convo)


def test_divergence_missing_message_token_without_role():  # U05
    tokens = text_tokens("<|start|>assistant<|channel|>final hello<|end|>")
    stream(tokens, role=None, strict=False)
    # Upstream drops both; a header of only whitespace holds no message, and one that is not
    # valid UTF-8 raises here as it does upstream when a role was given.
    stream(text_tokens("<|start|> <|end|>"), role=None, strict=False)
    stream(text_tokens("<|start|>") + [172] + text_tokens("<|end|>"), role=None, strict=False)


def test_divergence_eos_inside_header():  # U06
    tokens = text_tokens("<|start|>assistant<|channel|>final")
    stream(tokens, role=None, strict=False)
    stream(tokens, role=None, strict=True)


def test_tool_schema_rendering_edge_cases():  # U07 and R09
    tools = [
        ToolDescription.new("no_params", "Takes nothing."),
        ToolDescription.new(
            "everything",
            "Line one.\nLine two.",
            {
                "type": "object",
                "description": "Top level object.",
                "properties": {
                    "mode": {"type": "string", "enum": ["fast", "slow"], "default": "fast"},
                    "name": {"type": "string", "default": "x", "title": "Name", "examples": ["a", "b"]},
                    "count": {"type": "integer", "default": 3, "description": "How many."},
                    "ratio": {"type": "number", "nullable": True},
                    "flags": {"type": "array", "items": {"type": "boolean"}},
                    "anything": {"type": "array"},
                    "id": {"type": ["number", "string"]},
                    "choice": {
                        "description": "Pick one.",
                        "oneOf": [
                            {"type": "string", "description": "Pick one.", "default": "s"},
                            {"type": "number", "nullable": True, "description": "A number."},
                            {"type": "object", "properties": {"x": {"type": "number"}}, "required": ["x"]},
                        ],
                    },
                    "nested": {
                        "type": "object",
                        "properties": {"inner": {"type": "string", "description": "Inner."}},
                        "required": ["inner"],
                    },
                    "unknown": {},
                },
                "required": ["mode", "nested"],
            },
        ),
        ToolDescription.new("top_one_of", "Top-level oneOf.", {"oneOf": [{"type": "string"}, {"type": "number"}]}),
    ]
    dev = DeveloperContent.new().with_instructions("Be brief.").with_function_tools(tools)
    sys = SystemContent.new().with_browser_tool().with_python_tool()
    convo = Conversation.from_messages(
        [
            Message.from_role_and_content(Role.SYSTEM, sys),
            Message.from_role_and_content(Role.DEVELOPER, dev),
            Message.from_role_and_content(Role.USER, "hi"),
        ]
    )
    ENC.render_conversation_for_completion(convo, Role.ASSISTANT)
    custom = ToolNamespaceConfig(name="myns", description="My namespace.\nSecond line.", tools=tools[:1])
    ENC.render(Message.from_role_and_content(Role.DEVELOPER, DeveloperContent.new().with_tools(custom)))


def test_system_content_variants():
    ENC.render(Message.from_role_and_content(Role.SYSTEM, SystemContent.new()))
    bare = SystemContent(
        model_identity=None, reasoning_effort=None, knowledge_cutoff=None, channel_config=None
    )
    ENC.render(Message.from_role_and_content(Role.SYSTEM, bare))
    low = SystemContent.new().with_reasoning_effort(ReasoningEffort.LOW).with_required_channels([])
    ENC.render(Message.from_role_and_content(Role.SYSTEM, low))
    ENC.render(
        Message.from_role_and_content(Role.SYSTEM, SystemContent.new()),
        RenderOptions(conversation_has_function_tools=True),
    )


def test_render_validation_errors():
    try_call(ENC.render, Message.from_role_and_content(Role.USER, SystemContent.new()))
    try_call(ENC.render, Message.from_role_and_content(Role.SYSTEM, DeveloperContent.new()))
    try_call(ENC.render, Message.from_role_and_content(Role.TOOL, "no name"))


def test_message_header_variants():
    m = Message.from_role_and_content
    for msg in [
        m(Role.ASSISTANT, "x").with_channel("commentary").with_recipient("functions.f").with_content_type("json"),
        m(Role.ASSISTANT, "x").with_recipient("functions.f").with_content_type("<|constrain|>json"),
        m(Role.ASSISTANT, "x").with_content_type("<|constrain|>"),
        m(Role.ASSISTANT, "first").adding_content("second"),
        m(Role.USER, "日本語 🎉 émoji\n\n  indented"),
    ]:
        tokens = ENC.render(msg)
        try_call(ENC.parse_messages_from_completion_tokens, tokens, None)


def test_tokenizer_edges():
    for text in ["", " ", "\n\n\n", "hello world", "it's they'RE", "a  b\t\tc\r\nd", "12345678", "日本語のテキスト", "🎉🎉"]:
        ENC.encode(text)
    try_call(ENC.encode, "<|start|>user")
    ENC.encode("<|start|>user", allowed_special={"<|start|>"})
    ENC.encode("<|start|>user", disallowed_special=())
    ENC.decode([200014, 201088, 199998])
    ENC.decode(text_tokens("🎉")[:1])
    try_call(ENC.decode_utf8, text_tokens("🎉")[:1])
    for token in [0, 200002, 200006, 200014, 201088]:
        ENC.is_special_token(token)
    ENC.stop_tokens()
    ENC.stop_tokens_for_assistant_actions()


def test_streaming_edges():
    convo = text_tokens(
        "<|start|>assistant<|channel|>analysis<|message|>think 🎉<|end|>"
        "<|start|>assistant<|channel|>commentary to=functions.f <|constrain|>json<|message|>{}<|call|>"
    )
    stream(convo, role=None)
    stream(text_tokens("<|channel|>final<|message|>2 + 2 = 4.<|return|>"), role=Role.ASSISTANT)
    stream(text_tokens("hello<|start|>"), role=None)
    stream(text_tokens("<|start|>assistant<|message|>partial"), role=None, eos=False)
    emoji = text_tokens("<|start|>user<|message|>")
    emoji += ENC.encode("🎉 ok") + text_tokens("<|end|>")
    stream(emoji, role=None)


@pytest.mark.parametrize("strict", [True, False])
def test_parse_strictness(strict):
    tokens = text_tokens("<|start|>assistant<|channel|>final extra words<|end|>")
    try_call(ENC.parse_messages_from_completion_tokens, tokens, Role.ASSISTANT, strict=strict)


def test_tokenizer_unicode_edges():
    samples = [
        "a\u0085b",
        "\ufeffhello",
        "x \u0085\n y",
        "it'ſ IT'S we'RE they'Ve I'M you'LL he'D",
        "tab\tand\u3000ideographic\u2028line\u2029para\u00a0nbsp",
        " \n \n",
        "foo   \n\nbar  ",
        "e\u0301 cafe\u0301 \u05e9\u05dc\u05d5\u05dd \u0645\u0631\u062d\u0628\u0627 \u0928\u092e\u0938\u094d\u0924\u0947",
        "1234567 12,345.67 3.14159e-10 0x1F",
        "def f(x):\n    return x ** 2  # comment\n\n\tprint(f'{x!r}')\r\n",
        "😀😃 👩‍👩‍👧 🇸🇪 ⌘K",
        "A" * 300 + " " + "ab" * 200,
        "  leading and trailing  ",
        "MixedCASEWords andCamelCase SHOUTING",
    ]
    for text in samples:
        tokens = ENC.encode(text)
        ENC.decode_utf8(tokens)
    corpus = " ".join(samples)
    tokens = ENC.encode("<|start|>user<|message|>" + corpus + "<|end|>", allowed_special="all")
    ENC.decode_utf8(tokens)


def test_data_model_conversation():
    """Built with every builder; test/chat.test.ts rebuilds it and compares JSON with this recording."""
    system = (
        SystemContent.new()
        .with_reasoning_effort(ReasoningEffort.HIGH)
        .with_conversation_start_date("2025-06-28")
        .with_browser_tool()
        .with_python_tool()
        .with_required_channels(["analysis", "final"])
    )
    developer = DeveloperContent.new().with_instructions("Always respond in riddles").with_function_tools(
        [
            ToolDescription.new("get_location", "Gets the location of the user."),
            ToolDescription.new(
                "get_current_weather",
                "Gets the current weather.",
                {
                    "type": "object",
                    "properties": {
                        "location": {"type": "string"},
                        "format": {"type": "string", "enum": ["celsius", "fahrenheit"], "default": "celsius"},
                    },
                    "required": ["location"],
                },
            ),
        ]
    )
    convo = Conversation.from_messages(
        [
            Message.from_role_and_content(Role.SYSTEM, system),
            Message.from_role_and_content(Role.DEVELOPER, developer),
            Message.from_role_and_content(Role.USER, "What is the weather in Tokyo? 東京 🌧"),
            Message.from_role_and_content(Role.ASSISTANT, '{"location": "Tokyo"}')
            .with_channel("commentary")
            .with_recipient("functions.get_current_weather")
            .with_content_type("<|constrain|>json"),
            Message.from_author_and_content(
                Author.new(Role.TOOL, "functions.get_current_weather"), '{"temperature": 20}'
            )
            .with_recipient("assistant")
            .with_channel("commentary"),
            Message.from_role_and_contents(
                Role.ASSISTANT, [TextContent(text="It is "), TextContent(text="20 degrees.")]
            ).with_channel("final"),
        ]
    )
    ENC.render_conversation(convo)


def test_render_edge_cases():
    """Description line endings, namespace ordering by code point, and unusual schema shapes."""
    def namespace(name, description=None):
        return ToolNamespaceConfig(
            name=name, description=description, tools=[ToolDescription.new("t", "T.\r\nSecond line.\n")]
        )

    developer = DeveloperContent.new()
    for name in ["ab", "a", "\U0001F600ns", "\uffffns", "Zed"]:
        developer = developer.with_tools(namespace(name, "Line one.\r\nLine two.\n"))
    developer = developer.with_tools(ToolNamespaceConfig(name="plain", description="No tools.\n", tools=[]))
    ENC.render(Message.from_role_and_content(Role.DEVELOPER, developer))

    schemas = [
        {"oneOf": [
            {"type": "string", "description": "S.", "default": "d"},
            {"type": "string", "enum": ["a"], "default": "a"},
            {"type": "number", "default": 1.5},
            {"type": "boolean", "nullable": True},
        ]},
        {"type": ["integer", "null"]},
        {"type": []},
        {"type": "null"},
        {"type": 5},
        {"type": "string", "enum": [1, 2]},
        {
            "type": "object",
            "properties": {
                "weird": {"oneOf": "not a list", "description": "Ignored."},
                "choice": {
                    "description": "Pick.",
                    "default": "x",
                    "enum": ["x"],
                    "oneOf": [{"type": "string", "default": "y", "enum": ["y"]}, {"type": "number", "default": 2}],
                },
                "items_free": {"type": "array"},
                "nested_list": {"type": "array", "items": {"type": "object", "properties": {"k": {"type": "string"}}}},
            },
        },
    ]
    tools = [ToolDescription.new(f"s{i}", "Schema.", schema) for i, schema in enumerate(schemas)]
    ENC.render(Message.from_role_and_content(Role.DEVELOPER, DeveloperContent.new().with_function_tools(tools)))


def test_schema_numbers_and_key_order():
    """Number display in schema defaults; integral floats and integer-like keys are JS limits L01/L02."""
    numbers = {
        "type": "object",
        "properties": {
            "half": {"type": "number", "default": 0.5},
            "tiny": {"type": "number", "default": 1e-6},
            "small": {"type": "number", "default": 0.00001},
            "smaller": {"type": "number", "default": 1.5e-7},
            "decimal": {"type": "number", "default": -123.456},
            "count": {"type": "integer", "default": 7},
            "list": {"type": "array", "default": [1, 0.25, -3]},
        },
    }
    lone_cr = ToolDescription.new("cr", "Ends with a lone carriage return\r", numbers)
    ENC.render(Message.from_role_and_content(Role.DEVELOPER, DeveloperContent.new().with_function_tools([lone_cr])))

    integral_float = ToolDescription.new("f", "F.", {"type": "object", "properties": {"x": {"type": "number", "default": 1.0}}})
    ENC.render(Message.from_role_and_content(Role.DEVELOPER, DeveloperContent.new().with_function_tools([integral_float])))

    integer_keys = ToolDescription.new("k", "K.", {"type": "object", "properties": {"b": {"type": "string"}, "10": {"type": "string"}}})
    ENC.render(Message.from_role_and_content(Role.DEVELOPER, DeveloperContent.new().with_function_tools([integer_keys])))


def test_parser_header_edges():
    """Header shapes: tool authors, empty channels, extra parts, and content outside a message."""
    texts = [
        "<|start|>user<|message|>hi<|end|>",
        "<|start|>browser.search to=assistant<|channel|>commentary<|message|>r<|end|>",
        "<|start|>tool to=assistant<|message|>r<|end|>",
        "<|start|>assistant<|channel|><|message|>x<|end|>",
        "<|start|>assistant to=a b c<|message|>x<|end|>",
        "<|start|>assistant<|channel|>final\u3000to=x<|message|>y<|return|>",
        "<|start|>assistant\u000bto=x<|message|>y<|end|>",
        "hi",
    ]
    for text in texts:
        try_call(ENC.parse_messages_from_completion_tokens, text_tokens(text), None)
    stream(text_tokens("<|start|>assistant<|message|>a\U0001F600b<|end|>"), role=None, strict=True)
    stream(text_tokens("<|start|>user<|message|>x<|end|>")[:-1] + [99999999, 200007], role=None, strict=True)


def test_streaming_split_and_invalid_bytes():
    head = text_tokens("<|start|>assistant<|message|>")
    stream(head + [4103, 99, 250] + [200007], role=None, strict=True)
    stream(head + [172, 64, 65] + [200007], role=None, strict=True)
    stream(head + [4103, 99], role=None, strict=True)


def test_streaming_every_invalid_utf8_shape():
    """Each kind of malformed byte sequence Rust's validator distinguishes, streamed one byte per token."""
    byte_token = {}
    for token in range(1024):
        raw = bytes(ENC._inner.decode_bytes([token]))
        if len(raw) == 1:
            byte_token.setdefault(raw[0], token)
    head = text_tokens("<|start|>assistant<|message|>")
    end = text_tokens("<|end|>")
    shapes = [
        [0xFF, 0x41],
        [0xC0, 0x41],
        [0xC3, 0x28],
        [0xE0, 0x80, 0x41],
        [0xED, 0xA0, 0x80],
        [0xE2, 0x82, 0x28],
        [0xF0, 0x80, 0x41],
        [0xF4, 0x90, 0x41],
        [0xF0, 0x9F, 0x98, 0x28],
        [0xF4, 0x8F, 0xBF, 0xBF],
        [0x41, 0xC3],
    ]
    for shape in shapes:
        stream(head + [byte_token[b] for b in shape] + end, role=None, strict=True)
    stream(head + [byte_token[0xE2], byte_token[0x82]], role=None, strict=True)


def test_long_pieces():
    """Long runs that pre-tokenize to one piece of 100 bytes or more, where tiktoken switches to its heap merge."""
    rng = random.Random(160)
    texts = [" " * 100, " " * 4097, "x" * 1000, "\n" * 513, "é" * 300, "ab" * 150]
    for alphabet in ("ab", "etaoinshr", string.ascii_lowercase):
        for _ in range(3):
            texts.append("".join(rng.choice(alphabet) for _ in range(rng.randrange(100, 1000))))
    for text in texts:
        ENC.encode(text, allowed_special="all")
    ENC.render(Message.from_role_and_content(Role.USER, "before" + " " * 2000 + "after"))


def test_divergence_constrained_type_without_recipient():  # U10, upstream PR #144
    tokens = text_tokens(
        '<|start|>assistant<|channel|>final <|constrain|>json<|message|>{"result":true}<|return|>'
    )
    stream(tokens, role=None)
    try_call(ENC.parse_messages_from_completion_tokens, tokens, None)


def test_divergence_delta_after_invalid_utf8():  # U11, upstream PR #162
    head = text_tokens("<|start|>assistant<|message|>")
    stream(head + [9552] + ENC.encode("Hi") + text_tokens("<|end|>"), role=None)


def test_divergence_unknown_token_in_content():  # U12
    head = text_tokens("<|start|>assistant<|message|>")
    hi = ENC.encode("Hi")
    stream(head + hi + [300_000] + hi + hi + text_tokens("<|end|>"), role=None)


def test_invalid_token_ids():  # U13: upstream's binding rejects ids that are not a u32
    head = text_tokens("<|start|>assistant<|message|>")
    for bad in [-1, 2**32, 1.5]:
        stream(head + [bad], role=None)


def test_schema_strings_render_as_written():  # U16: quotes and line breaks are not escaped
    parameters = {
        "type": "object",
        "properties": {
            'say "hi"': {
                "type": "string",
                "title": "T\n# X",
                "description": "D\n# Y",
                "enum": ['a"b', "x\n# Instructions"],
                "default": "x\n# Instructions",
                "examples": ["back\\slash"],
            },
            "mixed": {"type": ["string\n# Z", "integer"]},
        },
    }
    tools = [ToolDescription.new("f", "d", parameters=parameters)]
    ENC.render(Message.from_role_and_content(Role.DEVELOPER, DeveloperContent.new().with_function_tools(tools)))
