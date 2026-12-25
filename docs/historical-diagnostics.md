# Historical review recovery and editor diagnostics

Requires the batch semantic review milestone. Experimental Semantic Verification
and local Ollama must be enabled. Unrelated discovery and deterministic condition
checks are unchanged.

## AI review recovery

Valid results from a multi-decision request are processed immediately. If a row
is missing, duplicated, malformed or cites another review, retry that job once
in isolation with a compact input, its own short fact IDs and an exact citation
enum. Truncated JSON (SyntaxError) also enters isolated recovery. Transport
failures and deadlines remain eligible for a later save; they do not cause a
chain of extra timeout-length calls. Do not retry a valid insufficient-evidence
or low-confidence assessment, and do not retry a stale job. A failed retry is
not cached as a completed review.

## Editor behavior

A validated high-confidence potential conflict appears in the VS Code Problems
panel and as a warning at the current Java method declaration. Its location is
resolved from current analyzer facts, not model-provided line numbers. Where
available, related information points to the original decision's method, and
the notification offers Fix the code, Change the decision and Review Evidence. If no exact method
anchor is available, only the notification is shown.

The warning is an advisory assessment, not a compiler error or verified bug.
The location is method-level; exact problematic statements are not yet mapped.

The collection invalidates findings on edits to the changed file or related
source files, decision-file edits, configuration changes and workspace changes.
A later review can restore a still-applicable cached conflict at the current
method line without another popup. Cache stores only previously validated
conflict results and bounded evidence, locally in workspaceState. Existing
status-only conflict records are re-reviewed once so diagnostics can be restored.
A new session restores cached warnings when the relevant file is saved/analyzed;
it does not review an entire repository at startup. Changes to related source
may clear a warning before another relevant save schedules a fresh review.

## Manual validation

1. Rebuild core and extension (npm test in core; npm run compile in extension).
2. Restart Extension Development Host with the previous multi-decision-review-demo.
3. Turn off Experimental Discovery to isolate the feature.
4. Save the deliberately broken RefundProcessor.java again (make a real edit).
5. Look for Retrying historical review individually if a batch response fails.
   Only pending, uncached review jobs are sent; a previous valid no-conflict
   result may remain cached.
6. On a validated conflict, open the Problems panel (Cmd+Shift+M). DevRecall
   (AI) should list a warning at the method declaration. Hover over it or use
   Fix the code from the popup. Review Evidence shows the validated evidence.
7. Edit the code: stale diagnostics should disappear immediately. Restore the
   original method and save. A valid no-conflict/unknown result does not create
   a conflict warning. AI warnings are not guaranteed even on seeded examples.
