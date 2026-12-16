-------------------------- MODULE StreamableParser --------------------------
(***************************************************************************)
(* The Harmony streaming parser (src/parser.ts, a port of upstream's        *)
(* StreamableParser) as a finite state machine over token classes:          *)
(*   "start"   <|start|>                                                    *)
(*   "message" <|message|>                                                  *)
(*   "stop"    <|end|>, <|call|> or <|return|>                              *)
(*   "other"   any other token: text, bytes, <|channel|>, <|constrain|>     *)
(*   "eos"     the end of the stream, which may come after any token        *)
(* in strict or non-strict mode, with or without a role given up front.     *)
(* Each step reads one token class, so TLC's search covers streams of every *)
(* length. What a header's text says is not modelled: whether it parses and *)
(* whether a malformed one holds a message are choices the model allows     *)
(* only where the code can make them.                                       *)
(*                                                                          *)
(* Every step records `edge`; test/formal.test.ts checks that the           *)
(* TypeScript parser takes exactly these steps. What a message's text is    *)
(* (the tokens between its <|message|> and its end) is checked there on     *)
(* real streams, since the model does not carry text.                       *)
(***************************************************************************)
EXTENDS Naturals, Sequences

Classes == {"start", "message", "stop", "other", "eos"}
Errors == {"none", "EXPECTED_START", "UNEXPECTED_EOS_IN_HEADER", "HEADER"}

VARIABLES
    strict,   \* strict mode
    at,       \* where the parser is: [ps: parser state, role: a role is pending,
              \*                       empty: the header has no tokens yet]
    halted,   \* "no", "eos" (the end of the stream was handled) or "error"
    last,     \* the last step: [cls, from, to, emit (messages emitted), err]
    edge      \* the last step as text, for trace conformance

vars == <<strict, at, halted, last, edge>>

Where(ps, role, empty) == [ps |-> ps, role |-> role, empty |-> empty]

(* A parser position as the TypeScript parser reports it: a role can only be
   pending outside a body, and only a header can be empty. *)
Show(w) ==
    w.ps \o "/" \o (IF w.ps = "Content" THEN "-" ELSE IF w.role THEN "role" ELSE "norole")
         \o "/" \o (IF w.ps = "Header" THEN (IF w.empty THEN "empty" ELSE "text") ELSE "-")

Num(n) == CASE n = 0 -> "0" [] n = 1 -> "1"

Render(step) ==
    (IF strict THEN "strict" ELSE "lenient") \o " " \o Show(step.from) \o " " \o step.cls
        \o " -> " \o Show(step.to) \o " emit=" \o Num(step.emit) \o " error=" \o step.err

Init ==
    /\ strict \in BOOLEAN
    /\ \E role \in BOOLEAN : at = Where(IF role THEN "Header" ELSE "ExpectStart", role, TRUE)
    /\ halted = "no"
    /\ last = [cls |-> "none", from |-> at, to |-> at, emit |-> 0, err |-> "none"]
    /\ edge = "init"

(* Reading token class `cls` moves the parser to `to`, emitting `emit` messages or
   raising `err`. An error, or the end of the stream, halts the parser. *)
Step(cls, to, emit, err) ==
    LET step == [cls |-> cls, from |-> at, to |-> to, emit |-> emit, err |-> err]
    IN /\ at' = to
       /\ halted' = IF err # "none" THEN "error" ELSE IF cls = "eos" THEN "eos" ELSE "no"
       /\ last' = step
       /\ edge' = Render(step)
       /\ UNCHANGED strict

Stay(cls, err) == Step(cls, at, 0, err)

(* Non-strict mode: a stop token or the end of the stream before <|message|>
   (divergences U05 and U06). A header with no tokens holds no message. With
   tokens, its message is recovered; with no role the header may be blank and
   hold none; and reading its role or channel may fail. *)
Recover(cls) ==
    LET done(emit) == Step(cls, Where("ExpectStart", FALSE, TRUE), emit, "none")
    IN IF at.empty THEN done(0)
       ELSE \/ done(1)
            \/ ~at.role /\ done(0)
            \/ Stay(cls, "HEADER")

ExpectStart(cls) ==
    CASE cls = "start" -> Step(cls, Where("Header", at.role, TRUE), 0, "none")
      [] cls = "eos" -> Stay(cls, "none")
      [] OTHER -> Stay(cls, "EXPECTED_START")

Header(cls) ==
    CASE cls = "message" ->
           LET parsed == Step(cls, Where("Content", FALSE, TRUE), 0, "none")
               \* Upstream leaves ExpectStart before parsing, so a header that fails
               \* to parse leaves the parser there with its role still pending.
               rejected == Step(cls, Where("ExpectStart", at.role, TRUE), 0, "HEADER")
           \* An empty header parses exactly when a role is pending to name its author.
           IN IF at.empty THEN (IF at.role THEN parsed ELSE rejected) ELSE parsed \/ rejected
      [] cls \in {"stop", "eos"} /\ ~strict -> Recover(cls)
      [] cls = "eos" -> Stay(cls, "UNEXPECTED_EOS_IN_HEADER")
      \* Strict mode keeps a stop token as header text, as upstream does.
      [] OTHER -> Step(cls, Where("Header", at.role, FALSE), 0, "none")

Content(cls) ==
    IF cls \in {"stop", "eos"}
    THEN Step(cls, Where("ExpectStart", FALSE, TRUE), 1, "none")
    ELSE Step(cls, at, 0, "none")

Read(cls) ==
    /\ halted = "no"
    /\ CASE at.ps = "ExpectStart" -> ExpectStart(cls)
         [] at.ps = "Header" -> Header(cls)
         [] at.ps = "Content" -> Content(cls)

Halted == halted # "no" /\ UNCHANGED vars

Next == (\E cls \in Classes : Read(cls)) \/ Halted

(* Every stream is finite: its end, which can always come, eventually does. *)
Spec == Init /\ [][Next]_vars /\ WF_vars(Read("eos"))

-----------------------------------------------------------------------------
(* Invariants *)

TypeOK ==
    /\ strict \in BOOLEAN
    /\ at.ps \in {"ExpectStart", "Header", "Content"}
    /\ halted \in {"no", "eos", "error"}
    /\ last.cls \in Classes \cup {"none"}
    /\ last.emit \in {0, 1}
    /\ last.err \in Errors

(* Messages are emitted only where a message ends: a stop token or the end of the
   stream in a body, or a non-strict recovery of a header that has tokens. *)
EmitOnlyWhereAMessageEnds ==
    last.emit = 1 =>
        \/ last.from.ps = "Content" /\ last.cls \in {"stop", "eos"}
        \/ ~strict /\ last.from.ps = "Header" /\ ~last.from.empty /\ last.cls \in {"stop", "eos"}

(* A stop token or the end of the stream inside a body always ends it with one message. *)
BodyEndsWithOneMessage ==
    (last.from.ps = "Content" /\ last.cls \in {"stop", "eos"})
        => (last.to.ps = "ExpectStart" /\ last.emit = 1 /\ last.err = "none")

(* A body opens only at <|message|> after a header. *)
BodyOpensOnlyAtMessage ==
    (last.to.ps = "Content" /\ last.from.ps # "Content")
        => (last.from.ps = "Header" /\ last.cls = "message")

(* After the end of the stream, nothing is left open. *)
NothingLeftAtEndOfStream == halted = "eos" => at.ps = "ExpectStart"

(* A header with no tokens is read exactly when a role is pending to name its author. *)
EmptyHeaderNeedsRole ==
    (last.cls = "message" /\ last.from.ps = "Header" /\ last.from.empty)
        => (IF last.from.role THEN last.to.ps = "Content" ELSE last.err = "HEADER")

(* Errors happen exactly in the specified situations. *)
ErrorsOnlyWhereSpecified ==
    /\ last.err = "EXPECTED_START" =>
          last.from.ps = "ExpectStart" /\ last.cls \in {"message", "stop", "other"}
    /\ last.err = "UNEXPECTED_EOS_IN_HEADER" => last.from.ps = "Header" /\ last.cls = "eos" /\ strict
    /\ last.err = "HEADER" =>
          /\ last.from.ps = "Header"
          /\ \/ last.cls = "message"
             \/ ~strict /\ last.cls \in {"stop", "eos"} /\ ~last.from.empty

StrictNeverRecovers == (strict /\ last.from.ps = "Header") => last.emit = 0

(* U06: non-strict mode never fails at the end of the stream inside a header. *)
LenientEosNeverFails == ~strict => last.err # "UNEXPECTED_EOS_IN_HEADER"

(* U05: with a role, a malformed header's message is recovered or the step fails,
   never dropped silently. *)
LenientRoleNeverDropsSilently ==
    (~strict /\ last.from.ps = "Header" /\ last.cls \in {"stop", "eos"} /\ last.from.role
        /\ ~last.from.empty)
        => (last.emit = 1 \/ last.err # "none")

(* Every stream ends: its end is always handled, or an error stops it first. *)
Terminates == <>(halted # "no")
=============================================================================
