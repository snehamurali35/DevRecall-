# Experimental AI discovery milestone

This adds open-ended discovery alongside the catalog. There is no requirement
that a predefined detector fires before the model can see method facts.

## Setup

From the DevRecall repository:

```sh
cd analyzer
mvn clean test-compile
mvn exec:java -Dexec.mainClass=com.devrecall.VerificationSmokeTest -Dexec.classpathScope=test
mvn exec:java -Dexec.mainClass=com.devrecall.SourceFactsSmokeTest -Dexec.classpathScope=test
cd ../core
npm test
cd ../extension
npm run lint -- --fix
npm run compile
```

Restart the Extension Development Host, open the demo-service workspace,
then open Settings and search for **DevRecall: Experimental Discovery**.
Check the setting (workspace scope) when ready to enable discovery. Alternatively,
merge this setting into the demo workspace's `.vscode/settings.json`:

```json
{ "devrecall.experimentalDiscovery": true }
```

Keep the existing extension launch environment `AI_PROVIDER=ollama` and
a locally downloaded model, e.g. `llama3.1:8b`. The setting is off by default,
and discovery is available only in trusted workspaces with Ollama selected.
The extension sends a bounded structured method-fact summary and relevant
decision feedback to the pinned loopback endpoint. It does not directly send
this new stream to a cloud API. Use a genuinely local model: a loopback URL
alone cannot guarantee that a separately configured model server performs all
inference locally. Do not turn this on for employer code without permission.

## Demo

Open `fixtures/RefundService.java` and run **DevRecall: Analyze Current File**.
The two existing detectors should return zero patterns. The generic facts
include the named refund and event-publishing calls. The model may ask about
retry idempotency, partial completion, or another evidence-grounded concern.
It may return no findings if it cannot justify one. The fixture is a lexical
example, not an implementation of payments or messaging.

Review a discovery; it is labeled "AI discovery (unverified)". The evidence
is displayed with the possible intents. If a registered structural condition
is applicable, it still requires explicit confirmation. Unsupported concerns
can be remembered without a check. Select **Not relevant — dismiss discovery**
to record dismissal instead. The decision file records the origin and evidence.

Save the unchanged file again: the same method snapshot is not automatically
reviewed again after feedback. Change the method's implementation and save:
a new snapshot is eligible for review, but an accepted concern with the
same anchor/key is not repeated. Ordinary catalogued decisions and deterministic
historical warnings still work even when discovery is disabled.

## How it works and current limits

- `SourceFactsExtractor` adds generic statement kinds, modifiers, return type,
  body availability and a SHA-256 fingerprint. No raw method body or
  comments are sent by the new discovery path. Number and text values are,
  except ones that look like secrets. Identifiers and values may be sensitive. Existing catalogued AI prompts are unchanged.
- `DiscoveryService` creates method-local fact IDs. The model cites those IDs;
  unknown/cross-method citations and low-confidence or low-impact findings are
  dropped. This validates citation existence, not semantic truth; confidence is
  self-reported and uncalibrated. A call name does not establish runtime effects.
- The model can invent new concern keys and categories; the only fixed
  vocabulary is the registered executable check types. Initially discovery
  supports registered method-targeted checks, not a replica rule attached
  to a synthetic method anchor.
- `ReviewService` preserves known questions and reserves a discovery slot.
  It caps a review at three total questions and discovery at two; the first
  six body-bearing, uniquely identified methods in a file are considered.
  This is an initial latency budget, not full-file coverage.
- `DiscoveryEvidence` compares method fingerprints before showing or saving
  discoveries. Accepted keys persist across implementation changes; a dismissed
  or unresolved discovery suppresses an identical snapshot. The experiment
  conservatively shows at most one novel concern per method per reviewed
  snapshot. Semantic equivalence across paraphrases and symbol moves is not
  fully solved.
- Confirmed, dismissed and unresolved discovery records are stored in the
  repository's existing decisions.json. Project-level counts by concern key
  provide weak feedback for future prompt prioritization. They do not change a
  model's weights, grant permission, prove risks, or create executable
  detectors. Explicit revisions, dismissal undo, cross-refactor matching,
  project-wide review and promotion to a human-reviewed catalog are future work.
- A confirmed intent without an executable condition is remembered but
  unmonitored. Future work must re-evaluate those intents against relevant code
  changes without claiming a deterministic violation.
- Use `npm test` for fake-provider tests: novelty with no existing detections,
  evidence rejection, confidence filtering, check allowlisting, feedback,
  stale evidence, and question budget. Local model quality needs separate
  evaluation; an empty discovery response is allowed.
