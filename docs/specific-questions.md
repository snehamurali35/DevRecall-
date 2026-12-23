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
4. **Ask** (`SpecificQuestions.ts`), at most two questions per method. Each is tied to a case, and each answer
   is a complete rule with the outcome it expects in that case.

A changed method almost always leads to a question, because the change itself is an intent worth recording. The
model has to return at least one. If none of its questions is about a case the change affects, DevRecall writes one from
the changed detail, with the computed difference as example: "SeniorDiscount#applies now decides with age > MINIMUM_AGE
instead of age >= MINIMUM_AGE. With age = 65, the earlier version returns true, and the current version returns false.
Which behavior is intended?" Only a rewrite that behaves the same is left alone.

## Earlier decisions

A change can break an earlier decision by mistake, or because the intent is new. When historical verification
reported a possible conflict, discovery compares both versions together with the related methods too (after reserving,
does releasing still put back the same stock?) and always asks whether that decision still holds, in addition to the two
questions. Earlier decisions about the method are also given to the model, which can ask about them itself.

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
- A second question that offers the same outcomes as the first is left out.
- "The current code already does this" is computed from the case, not the model's opinion.

## What is saved

- `requirement`: the chosen rule on its own, without the question. `title` still holds the question.
- `evidence`: the example and the agreed outcome. It is not part of the requirement, because the exact result
  can also depend on parts of the method the decision is not about.
- `dependencies`: methods that generated code found, when the question cites that finding.

The fields of `decisions.json` are unchanged; the status `superseded` is new. Requirements can now contain values from the code. Discovery itself
only talks to local Ollama, but the catalog questions include saved requirements in their prompt, and those can
go to a cloud provider if `AI_PROVIDER` is set to one later.

## When it runs

Changed methods come first, at most four methods per save. A method that did not change is not asked about
again in the same session. The project is read when the extension starts, so that the first save already has an
earlier version to compare with; changes made while VS Code was closed are not seen as changes.

## Limits

- Methods whose result depends on something the interpreter cannot follow (streams, lambdas, values the
  analyzer hides) have no cases. Questions about them rest on the ordinary facts.
- When only a constant in another class or an annotation on an interface method changed, no question is asked:
  discovery reads methods with a body in the saved file. Historical verification does review these changes.
- A finding of generated code is unreviewed. It can be wrong, and is labelled that way.

## Trying it

`npm run questions` in `core/` shows the questions for five sample changes with the real model. Each sample has an
earlier decision that the change breaks.
`--compare` also runs the earlier way of asking. `--case <id>` picks a case, `--list` shows them.
