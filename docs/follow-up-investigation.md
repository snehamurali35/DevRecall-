# Follow-up investigation (experimental)

Part of historical semantic verification (**DevRecall: Experimental Semantic Verification**, no new setting).
Before a review that found no conflict is accepted, the model says whether the facts and the delta were enough to tell
if the change broke past logic. If not, it generates what it needs, DevRecall runs it, and the review runs again.

## Steps

1. **First review**, as before. A `POTENTIAL_CONFLICT` that the facts show is reported directly. One that rests on code
   the review has not seen is investigated first, see "Conflicts that need checking".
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

A first review that already reports a conflict the facts support skips the investigation, so an obvious change proves nothing. Use the launch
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
round repeats those errors. When a function finds nothing, the next round names likely mistakes in it and the methods that
really read the changed property. A function that gave no result is not run again unchanged.

Property reads through loop and try variables (`for (Order order : ...) order.getPhase()`) are recorded as
`scoped-accessor-candidate`. Snapshots from before this are compared without treating them as a code change.

## Conflicts that need checking

A first-pass conflict is investigated before it is reported when the requirement names a class in words ("the nightly
archive job" is `ArchiveJob`) that appears nowhere in the facts, or when the model says its verdict depends on other code.
A changed condition on what the requirement is about is reported directly, because the facts already show it.

* The model is told which code is missing and asked to find out what it expects. One working analysis ends the questions.
* DevRecall then adds the analyzer's own facts about the named class, so the second review does not depend on generated code.
* If the change replaced one written constant by another (`CLOSED` to `SETTLED`), DevRecall applies both to the conditions
  in the named class: does the guarded call run with the new value, as that class is now? If it stops running, that
  confirms the first review's conflict even when the second reply is unusable. Conditions it cannot decide are left out.
  If it does run, the two places agree. A second review that still reports a conflict is asked once more, unless the requirement forbids the call.
* The log says whether the model's own function found the code or DevRecall looked it up.
* The result is a conflict, or "no conflict" only if the second review says so and the analyzer facts support it. Anything else is shown as
  "Possible conflict, not confirmed", never dropped.

This costs two or three extra model calls. One-word class names are not recognised, because they are ordinary words.

When one statement is replaced by another version of itself, a delta fact states both: "was ... in the recorded version,
now ... in the current version". Statements that cannot be paired with certainty stay separate added and removed facts.

## Testing business rules

Generated code can call `run(method, values)`. It interprets the recorded syntax of the old version, the new version or any
project method on example values and returns what it returned, threw and called. No project code is executed. A value the
code did not supply is reported as `undecided`, never assumed. This lets the model test a rule instead of reading for it.

DevRecall also runs both versions on 150 sets of the same example inputs before accepting any verdict:

* **Different results:** one example becomes evidence, for instance `price = 100, discount = 20, taxRate = 5` returned 400 and
  now returns 480. Whether that breaks the requirement stays the reviewer's question.
* **Same results every time:** the change is a rewrite. A "no conflict" stands without further model calls, and a reported
  conflict is investigated before it is shown. This is sampling, not proof.
* Not called the same: hidden values, division, casts, `switch`, `synchronized`, catch blocks, or a changed annotation or modifier.

A generated test that reports no broken rule counts as an answer only if it could have shown one: it ran both versions to a
result, and on at least one input where they differ (or the versions never differ). Otherwise the model is told which inputs
do differ. A number written as text (`"100"`) is used as a number, and a wrong field such as `data.fields` is named in the error.

When a generated test reports a problem, the input it chose becomes evidence of its own ("Generated test with ..."). The two
results in it come from DevRecall's runner, not from the function's text, so a conflict may rest on it.

If the changed method writes a different value and other code uses that property, a conflict is checked against that code before
it is reported. The model is also given up to six `relatedMethods` that share data with the changed method or words with the requirement.

The explanation of a conflict is the model's own wording and can be wrong even when the verdict is right. The warning therefore
also shows "Computed change", which DevRecall works out itself. The evaluation prints both.

Calls are followed into a project method only when its name and argument count fit exactly one. The recorded version is run
with the current code of those methods.

The example inputs include every number in either version, its neighbours and the values between them, so a limit that
moved from 20 to 30 is tried at 21, 25 and 30.

## Rule checks

In real runs the model rarely wrote a function that ran both methods correctly, so it no longer has to. For a business rule it
writes one expression that says what must be true, and, when the requirement is about two methods, which method runs `then`:

    then: demo.ReleaseService#release
    rule: other.state["item.getAvailable()"] === values["item.getAvailable()"]

DevRecall chooses 120 sets of inputs, runs the recorded and the current version, runs the other method on the state each one
leaves, and decides. `values` are the inputs, `result` and `other` have `returned`, `threw`, `calls` and `state`. The prompt shows
one example outcome, so the names exist. `==` ignores rounding differences.

A rule is refused, and the model told why, when it is false for the recorded version too, stays true whatever the changed method
does, never saw a difference between the versions, uses a name that does not exist, names a method in `then` without using
`other`, repeats the new calculation, or looks only at the changed method while another class uses the written value. Bare names
such as `quantity` and `item.getPackSize()` are read as `values["..."]`.

"The total is 50 and the fee is 0" is read as "if the total is 50, the fee is 0". A rule with several conditions is also tried
without each one the requirement does not mention: when the recorded version obeyed the wider rule and the current one does not, the wider rule is reported,
because the extra condition would have hidden the change.

Constants (`MINIMUM_AGE`), `result.threw instanceof SomeException` and call names without arguments (`"bank.transfer"`) are
understood. A constant the change moved has its recorded value. Texts that are only compared with each other ("is it the same
person?") get values, so a rule can name both. When `then` is set and the rule speaks of `result.calls`, it is also tried with
the calls of that other method.

A rule that holds can still be beside the point, so it is refused when what it demands changed in a case its condition leaves out,
when it looks at none of the results that changed, or when it accepts a value only the new code uses.

When both versions behave the same on every example input, no rule is asked for. If every condition was also true and false,
every compared number was below, at and above its limit, and the code has no loop or other construct that one example cannot
cover, the review ends there as "no conflict", whatever the first review said. Otherwise a review that insists on a conflict is
asked for an input that differs, and then shown as "not confirmed".

When the current version still makes every recorded call in the same order and only adds others the requirement does not speak
of, a reported conflict is asked which words forbid the added call. It stands if the review insists. One exception: when the review
says a recorded call was removed, that is known to be wrong. It ends as "no conflict" if the tested rule holds, otherwise as
"not confirmed".

A check that failed is corrected in a second, much shorter prompt: the requirement, a case where the versions differ, the failed
code and the reason. The model first says the requirement in words, "When ..., the method must ...", and then writes it.

- `(rule broken)`: a review that still sees no conflict is asked once more, and then shown as open, never as "no conflict".
- `(rule holds)`: a review that still sees a conflict is asked once more, and then shown as "not confirmed".

The rule is still the model's reading of the requirement. A wrong rule gives a wrong check, so it is printed with every result.
The other method is known only as it is now: when both were changed and neither combination obeys the rule, nothing is concluded.

### Testing a conflict before it is shown

A first review can misread the code. When it reports a conflict, the versions really differ on example inputs and the requirement
does not name the exact call that changed, the model is asked for one rule before the conflict is shown (one or two more model
calls). A broken rule, or no usable rule, leaves the conflict as reported. A rule that holds leads to a second review.

Limits in the requirement ("50 or more", "at most three", "never more than 20") are read without a model. When both versions
behave the same on every example on that side of the limit and differ only on the other, that is a fact marked `(limit unaffected)`,
and a conflict is reviewed again with it.

### Relations DevRecall finds itself

Neither a usable rule nor a careful reading of the numbers can be taken for granted, so before asking the model DevRecall
tries simple relations between the changed method and up to three related ones: a value ends where it started, two results add
up to an input, an action happens afterwards. `(relation broken)` means the recorded version obeyed it on every example
input and the current one does not. `(relation holds)` means only the current version fits the other method as it is now, so
both were changed together. A relation that is true, or false, for both versions is not reported.

A broken relation is treated like a broken rule: together with a first review that saw a conflict it confirms the conflict,
otherwise the result is shown as open. Only when the second review says the change does not concern the decision is it dropped.

When no rule was decided, DevRecall runs the changed method and then each method that uses the written value (at most two), both
as they are now, and gives the review the values at the start, in between and at the end: `100 at the start, 0 after reserve, 5
after demo.ReleaseService#release`. This needs no model.

When other code was looked up, the second review also has to say whether that code fits what is written now before its verdict.

## Values

Facts show number and text values: `percent > 20`, `role.equals("ADMIN")`, `@Query("select ...")`. They are saved with a
decision in `decisions.json` and sent to the local Ollama. They are left out of the question prompt, which may go to a cloud model.

* **Secrets stay hidden.** A value is replaced by `REDACTED_LITERAL` when it is assigned to, compared with or passed as something
  named like a password, secret, token or key, or when it has the form of one. This recognises common forms, not every secret,
  so look at `decisions.json` before committing it. The rules are in `analyzer/.../facts/Values.java`.
* **Long texts are cut** and end in a short mark that differs whenever the full texts differ.
* **Constants outside the method** start a review when their value changes, although the method is the same: constants of the
  same class, of a linked method's class, and `Limits.MAX_RETRIES` in another file. Not seen: a constant used only by a private
  helper, one imported with `*`, and one computed from other constants.
* **Queries on repository methods** are compared when the decision's method calls that repository through a field or parameter.
* **Decisions saved before this** have no values. They are compared as before, without values, and never report an invented
  change. "DevRecall: Add Values to Saved Decisions" fills them in where the method has not changed since.

## Evaluating with a real model

`npm run eval` in `core/` runs all cases in `core/eval/cases.mjs` against the local Ollama and prints expected and actual
verdicts. `-- --quick` runs five, `-- --case <id>` one, `-- --set tune|held-out|changed-value|needs-code` a group, `-- --write-code` makes the model write
code every time, `-- --repeat 3` shows how stable the answers are, `-- --list` lists the cases. Details, including the generated
code, are saved in `core/eval/results/`.

`-- --check` needs no model. It shows that each change reaches a review, and points out a case that expects a conflict although
both versions behave the same.

`-- --compare` runs the cases twice, once without generated functions, and lists which verdicts were right only with or only
without them. It uses the `needs-code` cases unless told otherwise. Those come in pairs, broken and harmless, where the change
itself looks alike and the answer lies in another method or in inputs chosen for the rule.

Tune with the `tune` cases only. The `held-out` score says how DevRecall does on something new, and only while nothing is
adjusted to it.
