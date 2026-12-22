# Structural evidence, phase 1

This upgrade reuses the Java analyzer's bounded semanticShape;
it does not execute source code or implement full control/data-flow analysis.
It reconstructs lexical call context (branches/conditions, selected direct
early exits, loops, try/catch/finally, synchronization and deferred scopes).
It validates the reconstructed call labels against the independently extracted
call list and reports incomplete shapes rather than guessing absent guards.
String and numeric values are shown, except ones that look like secrets. Conditions and scopes are approximate,
and resolved targets, dominance, actual runtime order and state/data flow are
not established.

New decisions capture these facts. Older snapshots remain as recorded;
only comparable complete context snapshots produce context changes.
Count deltas distinguish missing bounded facts from observed zero counts.
Order deltas describe first observed lexical occurrences, not runtime order.
Both direct and cross-file reviews use the same comparison. The AI receives
the added/removed facts, locally computed D facts, and relevance hints;
it cannot turn a category hint into a new requirement. Discovery also
receives bounded contexts. Existing decision files do not need migration.

Review cache policy 3 includes the selected Ollama model. Existing results
are rerun as necessary on the next saved changed method, with review-plan
counts in the Debug Console. A method unchanged relative to its remembered
baseline still does not need a historical review. No forced cloud calls.

Test from core/:
    npm test
    node --test test/analyzer-context.integration.mjs

The second command is an opt-in integration test using the actual local
Maven Java analyzer and temporary synthetic source, without Ollama.
Run it before evaluating model quality. To see D context facts in VS Code,
confirm a new requirement against the guarded version of a method, then
remove/move the guard and save. Preseeded legacy demos have no complete
historical snapshots and cannot produce a genuine before/after context
delta, although their current context is still available to the model.
