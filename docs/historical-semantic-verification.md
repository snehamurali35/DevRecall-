# Historical semantic verification (experimental)

This follow-on to open-ended discovery is category-independent. It leaves
`DiscoveryService.ts` and its prompt untouched. It reviews confirmed,
unmonitored method-level requirements when their anchored source changes,
even if zero known detectors fire. Deterministic verification still runs
first; historical AI review and open-ended discovery share the background
local-AI queue. These are advisory findings, not deterministic violations.

## Build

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

Restart the Extension Development Host. In the host's trusted workspace,
enable **DevRecall: Experimental Semantic Verification** in Settings.
It defaults to false and runs only when a local Ollama provider is selected
(`AI_PROVIDER=ollama`, e.g. a downloaded `llama3.1:8b` model). Experimental
discovery is a separate setting. Keep it enabled for new questions, or disable
it temporarily to isolate historical review.

## Isolated live demonstration

Open **examples/semantic-review-demo** in the extension development host.
It has a mock workflow, and an explicitly seeded TEST decision representing
a prior accepted intent. It never executes a real payment. It is a separate
workspace and does not change your existing demo-service decisions.

The seeded record uses an unfamiliar category, has condition null, and
contains legacy partial citations, not a fabricated original fingerprint.

Open RefundWorkflow.java and change only the method to:

```java
public void refund(String orderId) {
    paymentGateway.refund(orderId);
    paymentGateway.refund(orderId);
    orderEvents.publishRefunded(orderId);
}
```

Save. In Debug Console, expect automatic verification and then
`DevRecall: Historical semantic review of 1 remembered requirement(s).`
With a good model response, expect `POTENTIAL_CONFLICT` and an advisory
notification tied to the original requirement. The code calls refund twice
lexically; actual gateway side effects are not established. The seeded
requirement intentionally specifies the call constraint, not an unobserved
external payment guarantee. If the model lacks confidence or cites
unsupported evidence, it returns UNKNOWN instead of asserting a regression.

Review Evidence shows citations, the remembered requirement, and the possible
consequence. With a legacy record, it explicitly states that the original
snapshot is partial. Restore the single call and save: the same remembered
intent is reviewed again; no high-confidence conflict should be reported.
An unchanged saved snapshot is not repeatedly reviewed.

For a real baseline test, confirm an unmonitored discovery in a Java method
through the normal question UI. The decision now contains
`semanticBaseline.methodFingerprint` and `semanticBaseline.facts`.
Edit the method in a way that contradicts the explicitly confirmed behavior,
save, and inspect the historical review. The new-baseline path requires
cited changed evidence and current evidence. Restore the original code:
historical AI review skips the original snapshot. The previous replica and
annotation regression tests should still work without enabling semantic AI.

## Implementation and limitations

- Source facts include bounded method syntax structure, names, operators, and
  boolean literals, alongside existing calls and annotations. No full method
  source or comments are passed by this path. Number and text values are, except
  ones that look like secrets; see "Values" in follow-up-investigation.md.
  Identifiers and remembered intent can still be sensitive. Do not use on
  employer code without permission. The extension sends the new prompt
  directly only to its pinned loopback Ollama endpoint; a separately chosen
  cloud-backed model is not guaranteed to perform inference locally.
- Newly confirmed unmonitored method requirements store a bounded baseline in
  decisions.json, even when the optional AI reviewer is disabled. Existing
  decisions are not migrated or rewritten. Legacy discovery hashes remain
  compatible; earlier records provide only their existing citations.
- Only accepted unmonitored method anchors are reviewed, independent of category.
  Existing field-level legacy decisions without a method baseline remain
  unmonitored. Dismissed, unresolved and deterministically monitored decisions
  are excluded. Saved method moves/renames yield UNKNOWN; deleted files and
  invalid Java parse failures are still reported by the analyzer's error log.
- One model result per reviewed decision: POTENTIAL_CONFLICT, NO_CONFLICT_OBSERVED
  or UNKNOWN. None establishes verified correctness. High confidence is
  self-reported, not calibrated. Citation membership and changed-evidence
  checks reject nonexistent references but cannot prove semantic truth.
- A result other than POTENTIAL_CONFLICT is followed up with new questions, and generated analyses, before it is accepted.
  See [follow-up-investigation.md](follow-up-investigation.md).
- Reviews use the original confirmed requirement and baseline, not the previous
  model's interpretation. Source and requirement fingerprints invalidate cached
  assessments. A saved-file digest and decision identity are rechecked before
  presenting the warning, though normal editing races cannot be eliminated
  completely. The cache is local VS Code workspace state, not source control.
- A maximum of three pending semantic reviews are attempted per save; remaining
  work is logged and can be picked up on a subsequent review of changed source.
  Provider exceptions are not treated as completed reviews.
- This milestone does not yet trace cross-file dependencies, interpret dataflow,
  resolve symbols/call targets, observe deployment-side changes or generate
  validated executable tests. Truncated/redacted evidence can cause UNKNOWN
  and false negatives; potential warnings can also be false positives.
  No condition or accepted decision is created or changed by the AI reviewer.
