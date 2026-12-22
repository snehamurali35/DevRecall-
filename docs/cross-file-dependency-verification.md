# Candidate dependency index — experimental

Requires the historical semantic verification milestone. Keep the existing local
Ollama settings and turn on the extension's Experimental Semantic Verification.
No change to the open discovery prompt or model settings is required.

## Behavior

- Build a bounded workspace-local Java source inventory (up to 200 Java files,
  200 KB per file). Skip common generated directories. Log incomplete coverage.
- Identify candidate calls through class fields or method parameters using
  explicit imported or same-package declared receiver types. Only uniquely
  matching method name/arity with a body is linked; ambiguous overloads and
  varargs are skipped. Follow up to two candidate hops, 12 linked method
  snapshots per decision. No full type resolution or dynamic dispatch.
- Capture candidate dependency snapshots when a new accepted method-level
  unmonitored intent is confirmed while semantic verification is enabled.
- Maintain forward decision-to-file and reverse file-to-decision maps from
  current candidate links plus previously recorded links. Update local method
  facts for changed Java files on save. Check related source hashes before
  accepting model results.
- For a changed related method, compare against the saved dependency snapshot.
  Only relevant remembered decisions and bounded lexical facts are sent to the
  local semantic reviewer. Older decisions without dependency snapshots can
  receive current-state advisory review, but never a fabricated historical diff.
- A missing relationship is unknown, not evidence that the requirement has
  failed. A model result is advisory; existing deterministic checks are unchanged.

## Test

First, stop the Extension Development Host. From the DevRecall repo:

    cd analyzer
    mvn clean compile
    cd ../core
    npm test
    cd ../extension
    npm run compile

Restart the host. Open the separate folder examples/cross-file-review-demo as
the workspace, with the experimental semantic setting enabled and Ollama
running. This folder contains a deliberately seeded example decision, so there
is no need to generate exactly the right discovery question for this test.
The seeded entry is legacy: there is no fabricated dependency snapshot.

In OrderRepository.java change:

    return data.findByOwner(ownerId);

to:

    return data.findAll();

Save the file. In the parent VS Code Debug Console, expect the dependency-index
initialization message and Affected remembered decisions containing
DEC-fixture-order-visibility. The semantic model should receive the changed
repository method and original service intent. It may issue a potential
historical requirement conflict; a low-confidence answer, missing evidence,
or insufficient evidence is intentionally not an alert. An AI warning is
not guaranteed. Restore the file after testing.

For a new recorded dependency snapshot, select a developer-confirmed
method-level intent in an app whose method calls another concrete in-repo
class via a declared field/parameter. Look for a dependencies array in its
decisions.json. That array records the related source method's lexical
baseline BEFORE a later edit; it is separate from the live reverse lookup.

## Limitations

Does not yet resolve interfaces to implementations, generic type substitution,
inherited receivers, chained calls, local-variable receivers, Spring wiring,
arbitrary config or frontend/backend relationships, or whole-file deletion.
Same-arity overloads are intentionally omitted. It is a partial candidate graph,
not a guarantee of complete impact analysis. Index coverage can go stale after
unobserved changes; restart the host to refresh. Changes only to number or
text values are visible for decisions recorded with values. No new UI panels, highlights
or notification lifecycle are included in this milestone.
