# Follow-up investigation (experimental)

Part of historical semantic verification (**DevRecall: Experimental Semantic Verification**, no new setting).
Before a review that found no conflict is accepted, the model says whether the facts and the delta were enough to tell
if the change broke past logic. If not, it generates what it needs, DevRecall runs it, and the review runs again.

## Steps

1. **First review**, as before. A `POTENTIAL_CONFLICT` is reported directly.
2. **Built-in comparison** when a guard or boolean changed: every combination of the conditions involved (up to six) is
   evaluated on the recorded and the current version.
3. **Enough?** The model gets the requirement, delta, facts and built-in answers. If something is missing it names the
   missing information and writes up to three questions, each with one check:
   - `scenario`: is a call reached, in each version, when for example `approved = false`?
   - `callers` / `callees`: has the guard moved up- or downstream?
   - `tool`: an approved analysis from the toolset.
   - `code`: a new analysis function written for this question.
   A second round lets it correct a failed analysis or ask for more.
4. **Second review** with the answers as evidence: `P` executed comparison, `Q` linked method, `G` generated analysis.

Extra model calls per changed requirement: one when the facts are enough, at most three otherwise.

## Result rules

- A changed condition tied to the requirement that is still unexplained is never "no conflict", even if the model says
  so twice. It becomes `UNKNOWN` with `needsReview`, shown as a warning on the method.
- If the model asked for information and no check produced any, "no conflict" becomes `UNKNOWN`. It is shown as a warning
  when the delta mentions what the requirement is about.
- Generated evidence cannot support a conflict alone; the current code and the change must be cited too.
- Finding nothing is not treated as proof of absence, because the function itself may be wrong.
- Findings that also appear when the function is given no code are rejected as hard-coded.
- A rewrite that reaches the calls in exactly the same cases can still be "no conflict".

## The sandbox

Generated functions run in QuickJS (a separate JavaScript engine compiled to WebAssembly) inside a worker thread. They
receive a JSON copy of analyzer facts and nothing else: no file, network, process, module loading or timers. Limits:
500 ms, 48 MB, and the thread is ended after 3 seconds whatever it is doing. Project-wide data covers up to 60 files and
300 methods, nearest to the change first, and skips files that differ from the index.

## The toolset (`devrecall-analyses.json`)

1. When no existing check fits, the missing capability is recorded next to `decisions.json`, with its questions and
   decisions. Similar needs are merged; the same code change counts once.
2. The first generated function that works for a need is kept as a proposal, with the example it worked on.
3. When two different changes have needed it, DevRecall offers it for review. **DevRecall: Review Proposed Analyses**
   opens the list at any time.
4. The review shows the code and its tests: it reproduces the example, is repeatable, copes with missing input, and uses
   its parameters rather than fixed names. It cannot be approved while a test fails.
5. Once approved it is offered to later investigations by name. Editing its code withdraws the approval.

Commit the file to share the toolset with a team, or add it to `.gitignore` to keep it local.

## Limits

- Only the model's own judgement triggers a request when nothing boolean changed, so a model that wrongly says "enough"
  can still miss a conflict.
- Text and number values are removed from the facts before the model or a function sees them. SQL/JPQL inside `@Query`
  or a string is therefore invisible; query methods such as `findByStatus` are visible.
- Conditions are modelled lexically. Exceptions from called methods, dispatch and field changes elsewhere are not.
  Loops over collections, `catch`, `switch` and lambdas are undetermined, not guessed.
- Decisions without a `semanticBaseline` have no recorded version, so analyses see only the current code.
- The analyzer keeps 240 syntax nodes per method (was 90). Decisions recorded from now on store that whole syntax.

Set `DEVRECALL_DEBUG_SEMANTIC_INPUT=1` to log the review input. Every step is logged
as `DevRecall investigation ...`, including generated code.

## Try it

- `examples/context-delta-demo`: the approval guard was removed. Save `RefundProcessor.java`; expect a warning.
- `examples/generated-analysis-demo`: `cancel` no longer sets the status that `RefundJob` selects by, and no boolean guard
  is involved. Save `OrderService.java` and watch the Debug Console for the generated analysis.

### Does the model really write code?

A first review that already reports a conflict skips the investigation, so an obvious change proves nothing. Use the launch
configuration **Run Extension (test generated analysis)**. It sets `DEVRECALL_TEST_INVESTIGATION=1`, which reviews on every
save, investigates even after a conflict, and requires a generated function in the first round. It opens
`examples/hidden-dependency-demo`, where the answer is only in `ArchiveJob.java`, which neither calls nor is called by
the changed method. Turn on Experimental Semantic Verification there.

1. In `OrderCloser.java` change `OrderPhase.CLOSED` to `OrderPhase.SETTLED` and save. A working analysis names
   `ArchiveJob` and `OrderPhase.CLOSED`: closed orders no longer reach the job.
2. Control: in `ArchiveJob.java` change the condition to `order.getPhase() == OrderPhase.SETTLED`, save, then save
   `OrderCloser.java` again. The analysis should now report `SETTLED`. If the result does not follow the file, the model
   is guessing.

`Analysis failed` in both rounds, or `found nothing`, means the model wrote code that does not work. To see whether it asks
for more by itself, repeat step 1 with the normal launch configuration.

Tests: `npm test` in `core/`, and `node --test test/analyzer-context.integration.mjs` for the real Java parser.

## Which changes a requirement is checked against

* A requirement worded about one method ("Should the method ...") is not checked against another
  method that only reads the same property. The result is `UNKNOWN` with the reason, never "no conflict",
  and no warning is shown. Rules worded for the whole application ("Inactive members must never ..."),
  writers of the property, the property's own class and methods on a call path are still checked.
* A requirement whose answer is a locking or concurrency mechanism keeps its first verdict when the
  change contains no trace of locking on either side, so a changed condition alone does not escalate it.
* In the second review the model states what the requirement is about and whether the change affects
  that, before it gives a verdict. A conflict with "no" there is not reported.

## When generated code fails

Hyphenated parameter names are converted to camelCase in the code and in `params`. A parameter that is
used without a value, an unknown name or a null access is reported with what to correct, and the next
round repeats those errors. A function that failed is not run again unchanged.
