# Specific engineering questions

Runs after historical verification when **DevRecall: Experimental Discovery** and **Experimental Agentic
Discovery** are on (Ollama, trusted workspace). A saved decision is only as useful as the question behind it:
"handle short stays appropriately" cannot be checked against later code, "return 0 up to and including
30 minutes" can.

## What "specific" means

A question is about the intent behind one concrete implementation detail: something the code does so that the program
achieves its purpose, visible in the facts, that a later change could break unnoticed. An order of steps, a condition, a
call that is made or left out, which method is responsible for something, or how two methods fit together. Numbers are
the example that shows what the detail does. They are not what makes a question specific.

## The logic of the file comes first

Looking only at what changed leads to questions like "X now calls A instead of B, is that right?". The intent behind a file is
bigger than that, and new code has nothing to compare with. So before anything else:

1. **Explain it.** The model reads the whole saved file (`code` in the analyzer output, secrets hidden, never saved) and only explains it: what it is for, who notices it,
   what each case means, and how the code works (checks, locks, limits, annotations, failures, settings; there is no fixed list). It is not told what is decided or
   what changed. With the file it gets the methods that use the result and where they pass it on, the types its constants belong to, and the first part of the
   project's README (`surroundings`, `projectSummary`). The same code is explained once per session.
   `understood` in `Understanding.ts` then compares the explanation with the code. Cases and mechanisms that are not in the code go, and so does a sentence with a number or
   name that is nowhere, or with steps in another order. What is left says how it is known: read from the code, or a guess. A guess never becomes a fact in a question.
   DevRecall lists the parts of each method (`partsOf`): cases, checks, everybody a check lets through (`waysThrough`), values, annotations, failures. The model says for each one whether
   a choice is behind it, so that several decisions in one change are all found.
   With it the model names the choices behind the code: the moment in which each one shows, what the code does today (`today`) and one or two other behaviors (`others`), with who
   gains from each. A choice stays when it has a moment and another behavior somebody gains from (`choice`). What is left out is written to the log with the reason.
   When the answer breaks off, its finished parts are used; without any choice in them the model is asked once more for the choices alone.
   **Then DevRecall puts the topics in order**: a field or annotation with a new value; a case that is new, gone or undecided and how the cases belong together (`topicsOf`);
   then the choices the model named. A check, a lock or a limit on the same line is only background and never takes the place of a choice. When nothing is
   named, the first check, failure, annotation or value that no decision names is asked about (`mechanismTopic`), but never a lock.
   Every topic has a question of DevRecall's own for when the model has no good one. A field counts as part of the methods that use it (`settings`), so a new pool size or
   limit is a change.
   **All decisions of a change are listed first.** At most three are asked at once. The others stay on a list (`onOpen`) that VS Code offers from the status bar until the method changes or VS Code
   is closed. A decision for which no good words were found stays on it as well.
2. **Look into it, if needed.** The model says which method in other code has to be read to ask well. Only then the generated functions of step 3 below run, with a second round
   only when the first one found nothing. What they find is added to the question. It never settles or drops one.
3. **Ask.** The model writes the question and two or three answers, each another behavior with its reason and its outcome in that situation (`intentPrompt` in
   `SpecificQuestions.ts`, checks in `logicQuestion`). What changed is one of the facts.
   The question tells the rule the code follows today and asks for the rule that should hold: always or only when, who may, how many. Question, answers and explanation are in everyday
   words (`everyday`); one line names the file and method, VS Code marks the lines, and only the saved rule names the code. Words such as "semaphore", or answers of which none is
   today's behavior, are sent back once (`improvable`). A question about work on the code ("when the limit is changed") or about another moment is sent back.
   DevRecall writes the answer for today's code: the step, its condition and what is done after a failure are read from the statements (`todayRule`). The model may word it, and its rule stays
   only when it says at least as much (`groundedAnswers`). An alternative that needs a person, system or method the project does not have is left out.
   Besides the answers there is **This can't happen**. It is saved with the moment and the status `dismissed`, checks nothing, and is told to the model later, so that it does not come up again.
   One that asks whether the code is correct or intended is refused.
   Two answers for the same behavior, two that both describe the code, or a "why" question are sent back once. After that only different behaviors are
   kept (`distinct` in `QuestionWording.ts`). When one is left, DevRecall adds its opposite if the rule names one call; otherwise the question is dropped.
   A question is sent back once (`incomplete` in `QuestionWording.ts`) when a rule about a condition covers only one side ("refund if ..." instead of "only if"),
   when it leaves out a value the copied code sets, when the consequence describes the normal outcome, or when the question already states a purpose.
   One weak answer is left out at once when two different behaviors are left without it, and only otherwise the model is asked again. The question stays when at least two different behaviors are left.
   It is also sent back when an answer repeats an accepted decision of the same method in other words, or speaks of another order of steps than
   the question (`decidedAlready` and `otherOrder` in `AnswerCheck.ts`). A repeated answer is never shown: without it, the question needs two answers
   and one that fits the code, otherwise it counts as answered. Only close wording is recognized, so a decision put very differently can come up again.

Methods that somebody just wrote or changed come first. The steps below then ask about the difference itself in two cases only: the
change broke an earlier decision, or the model had nothing usable to ask about the logic.

Whether the current code already follows an answer is the opinion of the model here, and the answer says so. For computed cases it is computed.

## Steps, per method

1. **Run it.** The interpreter of historical verification runs the method on example inputs
   (`MethodCases.ts`). It keeps the inputs around which the behavior changes (30 and 31 minutes), two
   conditions that apply together, and one example per outcome. No model is involved, so these are facts.
2. **Compare it** with the version last asked about, if it changed. A rewrite that behaves the same is not
   presented as a change.
3. **Probe it with generated code** (`MethodProbe.ts`). The model writes one or two functions about what the
   cases do not show, for example which other methods compare the same property. They run in the same sandbox
   over analyzer facts, get one correction round, and are recorded in `devrecall-analyses.json` for approval
   like those of historical verification. Approved ones can be used here.
4. **Ask about the change**, in the two cases above. DevRecall decides what is asked and which rule each answer saves, because both are computed
   (`SpecificQuestions.ts`). The model words the question, the two answers and the reason behind each
   (`QuestionWording.ts`), and the developer only selects one. When generated code found another method that matters, the
   model may add one question about that. For a method that did not change, the model writes up to two questions itself.

A changed method almost always leads to a question, because the change itself is an intent worth recording. If the
wording of the model is refused twice, the question is shown as DevRecall wrote it: "SeniorDiscount#applies now returns
age > MINIMUM_AGE instead of age >= MINIMUM_AGE. Which behavior is intended?" The computed example stands below it. Only a
rewrite that behaves the same is left alone.

## Earlier decisions

A change can break an earlier decision by mistake, or because the intent is new. When historical verification
reported a possible conflict, discovery compares both versions together with the related methods too (after reserving,
does releasing still put back the same stock?) and always asks whether that decision still holds.

In VS Code the warning itself asks this, so the question list does not ask again, and other questions about the
changed method wait. **Fix the code** confirms the decision. **Change the decision** lets the local model propose two
or three new intents that fit the code as it is (`ChangedIntent.ts`); the selected one replaces the decision, and
"None of these" saves nothing. The two answers below appear only when discovery finds a broken decision that
verification did not warn about.

- **It still holds**: the decision stays, with the date of the confirmation in its `evidence`. The warning stays
  until the code is changed back.
- **There is a new rule**: the new decision is saved. DevRecall then asks whether it replaces the earlier one. If
  so, the earlier one gets the status `superseded`: it stays in `decisions.json` as history but is no longer
  checked. Nothing is replaced without that answer.

## What is checked without the model

- A question that names no concrete detail of the code (a call, a condition, a property, another method), an answer that cannot be read alone or says
  "appropriately", two answers with the same rule, and names that are not in the facts are refused. The model
  gets one chance to correct them. After that the question is dropped, unless the method changed and DevRecall
  has no computed difference to ask about. Then the last one is kept, since a loose question beats none.
- Rules are tested on the runs (`AnswerCheck.ts`). An answer may differ from the code in the case it is about. Elsewhere a
  rule that neither the current nor the earlier version follows is refused, as are answers that all lead to the same outcome,
  "exactly at the threshold" for a case that is not, and a question about an earlier decision in a case the change
  does not affect. A rule in words this cannot read is not refused, so a wrong one can still get through.
- Wording is refused when it says something false about the current code ("fee returns 0 for orders of 50 or more"), when
  a label belongs to the other answer, or when it asks whether the change was intentional.
- After a change, one answer keeps the earlier behavior and one the current behavior. In a question the model wrote
  itself, DevRecall fills in what each version did in the example, and refuses a rule that says something else: "approval before reimbursement" is not the earlier
  behavior if the earlier version did not reimburse in that case. The reason also comes from the model, because the
  developer only selects an answer. It is cut off when a run contradicts it. A reason that no run can test stays, so it can be wrong.
  It is saved as a sentence of its own ("... Reason: Customers can find every invoice."). One that says nothing concrete is left out.
- Answers worded by the model do not start with "Yes" or "No", because which one is a yes depends on how the question is put.
- An answer that is limited to one value of a yes/no input is refused when the runs show that the input makes no difference, and so is an
  answer about the order of steps when the current version leaves the step out.
- When a change makes another method call something it did not call before ("MonthlyBilling#bill calls cashier.collect"), or stop calling it, the question says so.
- For a method that returns whole numbers, examples that divide evenly are preferred; otherwise the decimals of the final result are cut off as in Java. Rounding in the middle of a calculation is not simulated.
- A question that is not about what changed is refused, and an earlier decision about orders of 50 or more is shown with such an order.
- A second question that offers the same outcomes as the first is left out.
- "The current code already does this" is computed from the case, not the model's opinion.

## What is saved

- `requirement`: the chosen rule on its own, without the question. `title` still holds the question.
- `evidence`: the example and the agreed outcome. It is not part of the requirement, because the exact result
  can also depend on parts of the method the decision is not about.
- `dependencies`: methods that generated code found, when the question cites that finding.
- `dataKeys`: properties the question or an answer speaks of, such as `demo.Appointment#cancelled`. Historical verification then also reviews the
  decision when another file changes how that property is set.

A decision about the logic that is accepted is not asked again while the same code shows it, and a method that is changed back to the version a
decision was made on leads to no question about the change. When you confirm a decision the current code clearly breaks, the other questions about
that method are left out until the code is changed.

The fields of `decisions.json` are unchanged; the status `superseded` is new. Requirements can now contain values from the code. Discovery itself
only talks to local Ollama, but the catalog questions include saved requirements in their prompt, and those can
go to a cloud provider if `AI_PROVIDER` is set to one later.

## When it runs

Changed methods come first, at most four methods per save. A method that did not change is not asked about
again in the same session. The project is read when the extension starts, so that the first save already has an
earlier version to compare with; changes made while VS Code was closed are not seen as changes.

## Limits

- Of a file longer than about 9000 characters the model reads the head and the methods that changed.
- Reading the file and asking about its logic takes about two to eight model calls per saved file.
- Methods whose result depends on something the interpreter cannot follow (streams, lambdas, values the
  analyzer hides) have no cases. Questions about them rest on the ordinary facts.
- When only a constant in another class or an annotation on an interface method changed, no question is asked:
  discovery reads methods with a body in the saved file. Historical verification does review these changes.
- A finding of generated code is unreviewed. It can be wrong, and is labelled that way.

## Trying it

`examples/full-workflow-demo/README.md` goes through the whole workflow in VS Code: questions, saved decisions, warnings and a replaced decision.

`npm run questions` in `core/` shows the questions for seven samples with the real model: large new code that writes records, what a field is used for, access, calls at the same time and limits. They were written after this
step and must not be used to improve it (`eval/question-cases.mjs`). `--changes` runs six small changes that are new too, `--known` the ones that were used.
`--compare` also runs the earlier way of asking. `--case <id>` picks a case, `--list` shows them.

## Marking questions

`npm run questions -- --review` runs twelve different kinds of code with the local model. Four of them are new and must not be used to improve the questions. The results also hold every model call that failed, with its time and reason, and what was left out. After the run it shows the code of each file
and asks two things about each question: whether it is worth deciding, and whether its answers are good. `-- --rate` marks the rest of the last run later. The marks are saved in
`eval/results`. Computed checks cannot tell whether a question is worth asking; these marks can.
