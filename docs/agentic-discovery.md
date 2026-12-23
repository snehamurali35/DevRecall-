# Agentic discovery (experimental)

Optional investigation step before open-ended discovery. Off by default.
Enable **DevRecall: Experimental Agentic Discovery** (requires Experimental Discovery,
`AI_PROVIDER=ollama`, and a trusted workspace).

In the editor each method is now probed before a question about it is written. See
[specific-questions.md](specific-questions.md). The model-selected lookups below run only when
`AgenticOptions.probe` is not set.

## What it does

1. Takes the uniquely identified method anchors discovery already uses (M1..Mn, batched).
2. Runs at most 3 model-selected read-only lookups per batch, in addition to bounded deterministic seeds, each `tool + anchor + symbol`:
   - `callees` / `callers`: facts about linked methods (conservative declared-type call graph).
   - `method_facts`: facts about one linked method.
   - `decisions_for`: remembered developer decisions recorded for a linked method.
3. Runs the existing discovery call with the gathered facts added as citable evidence
   (`M1.T1`, `M1.T2`, ...). All existing validation applies unchanged.

## Guardrails

- Tools return only bounded analyzer facts. No source text, files or network.
- A lookup must name a symbol in that anchor's neighbourhood (itself, direct callers/callees,
  and neighbours discovered by earlier lookups, max 8). The step schema enumerates them.
- Duplicate or out-of-reach requests, and malformed steps, end the loop after two.
- At most 8 gathered facts per anchor. Cited ids must exist for that anchor.
- Remembered requirements are labelled as intent and do not count as behavioral evidence;
  a question must still cite a call, annotation or related-method fact.
- The agent cannot create or change decisions. Any failure falls back to normal discovery.
- If no anchor has a resolvable neighbour or a declared-type reference candidate (see below), there is no
  investigation and exactly one model call.

## Provenance: what a confirmed decision depends on

Evidence the agent retrieves is recorded as structured provenance, not just text:
`{kind, relationship (callee|caller|method|decision), file, symbol, methodFingerprint, facts, cited}`.
Only sources whose facts the question **cited** are kept; retrieved-but-uncited facts are not provenance.

- Method provenance is stored on the confirmed decision as `dependencies` entries with
  `relationship: "investigated:caller"` (or `callee`/`method`) and the full lexical facts at that time.
  The existing file-to-decision map already indexes `dependencies`, so a later change to, say, an upstream
  caller's approval check now selects the decision for historical review. Before this, only downstream
  callees were captured, so such a change produced no review.
- The historical planner resolves these dependencies directly. A caller that no longer resolves to a direct
  call is still reviewed (the guard may have moved); a deleted method is reported as unavailable.
- Multi-hop: when the agent follows a link from one linked method to another (anchor <- B <- C), the
  source records the method it was found `via`. The path is saved whole: B is recorded even if the
  question cited only C, because B is the link a change could break. Reviews describe the chain
  (`C -> B -> anchor`), not a direct call.
- Decision provenance (a remembered requirement that informed the question) is used for currency only.

## Keeping evidence current

- Before a linked file's facts reach the model, the file is verified against disk; if it changed it is
  re-analyzed and merged into the index. Unsaved or unreadable files are excluded, never trusted.
- `isQuestionCurrent(question, output, context)` with a context also requires every investigated method's
  fingerprint and every investigated decision's key to match what the question was generated from.
  Confirmation builds a fresh project snapshot for this check and refuses to record on a mismatch.
  Without a context it checks only the anchor method (display-time behavior).

## Cost and limits

Up to 3 extra sequential local model calls per method batch when linked methods or declared-type reference
candidates exist.
Each step is logged to the Debug Console as `DevRecall agent step: {...}`.
Each stale linked file costs one single-file analyzer run (cached per save). Confirming a question that used linked evidence builds one fresh project snapshot.
Call-graph links are lexical candidates (declared field/parameter types), not resolved
dispatch. Facts are partial: missing context is not evidence of a missing guard.
Model quality is unmeasured; see the evaluation suggestion in the review notes.

Test from core/: `npm test` (scripted-model tests; no Ollama required).

## Project-wide function reference search

The agent can now choose `find_references` with `query` set to a function name
observed in the selected method (its own name or a name it invokes). This
searches exact Java AST call names across indexed files, including calls whose
receiver or overload could not be resolved by the graph. It ranks declared-type
and identical call-spelling candidates first and returns at most three methods.
Same-name matches are **candidate evidence only**: two `save()` calls do not
prove they write the same database. No comments, raw full source, or arbitrary
filesystem paths are searched.

- Each result is included as `M1.T1`, etc., with structured origin (file, symbol,
  relationship, searched name and candidate strength). Named investigated methods
  in the generated question require a citation to their evidence.
- If a model retrieves nothing, one bounded observed-name search is attempted
  per empty anchor without another model request. Lookup outcomes are included
  in subsequent agent prompts to discourage repeated unsuccessful requests.
- When a developer confirms a cited concern, the evidence ID and origin are
  written into the existing decision evidence strings, and dependencies use
  `investigated:reference:<name>` with the recorded lexical facts and fingerprint.
  The existing historical planner selects those files on later saves, including
  when an original occurrence disappears. Focused lexical name counts support
  deltas even if a call was beyond the ordinary call-fact budget.
- No decision is created without user confirmation. Uncited search results do
  not become dependencies. Existing Java decision schema is unchanged by this
  addition (the relationship remains a string).
- Scope: searches indexed method call expressions, not field reads/writes,
  schema mappings, method references, reflection, exact dispatch, or shared
  database identity. Newly added unseen call sites are not automatically
  attached to old decisions; this phase watches recorded reference sources.

### Reference search: precision rules

- **Generic names** (`add`, `get`, `put`, `size`, `toString`, logging and stream helpers, and similar; see
  `GENERIC_NAMES` in `DependencyIndex.ts`) only match when the receiver's declared type and arity agree.
  Persistence verbs such as `save`, `update` and `delete` are not generic.
- **Gating:** investigation runs only when an anchor has a resolved neighbour or a declared-type reference
  candidate. A same-name match alone never starts an investigation or seeds the fallback lookup.
- **Evidence:** a same-name candidate fact may accompany other evidence but cannot be the only behavioral
  evidence for a question.
- **Persistence:** only declared-type candidates become stored `investigated:reference:<name>` dependencies.
  Same-name candidates are retrieval hints and are dropped before confirmation.
- **Merging:** one dependency per method. Resolved callee captures win, then investigated
  caller/callee/method links, then references.
- **Ranking:** declared-type first, then identical call spelling, a different file, and the same directory;
  remaining ties break by file name and symbol.
- **Prompt size:** the step prompt lists only names that currently have a candidate, compact observations and the
  last six attempts. A warning is logged when the discovery prompt is over 20,000 characters, and the Ollama
  provider warns when the prompt may not fit `OLLAMA_NUM_CTX` (default 8192) or when Ollama reports a
  prompt that filled the window.
- **Diagnostics:** every discovery question the validator drops logs `DevRecall: discovery question rejected`
  with the reason (for example `confidence is medium, not high`).
