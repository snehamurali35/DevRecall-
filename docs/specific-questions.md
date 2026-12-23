# Specific engineering questions

Runs after historical verification when **DevRecall: Experimental Discovery** and **Experimental Agentic
Discovery** are on (Ollama, trusted workspace). A saved decision is only as useful as the question behind it:
"handle short stays appropriately" cannot be checked against later code, "return 0 up to and including
30 minutes" can.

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

## What is checked without the model

- A question that names no exact value, condition or call, an answer that cannot be read alone or says
  "appropriately", two answers with the same rule, and names that are not in the facts are refused. The model
  gets one chance to correct them. After that the question is dropped.
- "The current code already does this" is computed from the case, not the model's opinion.

## What is saved

- `requirement`: the chosen rule on its own, without the question. `title` still holds the question.
- `evidence`: the example and the agreed outcome. It is not part of the requirement, because the exact result
  can also depend on parts of the method the decision is not about.
- `dependencies`: methods that generated code found, when the question cites that finding.

The format of `decisions.json` is unchanged. Requirements can now contain values from the code. Discovery itself
only talks to local Ollama, but the catalog questions include saved requirements in their prompt, and those can
go to a cloud provider if `AI_PROVIDER` is set to one later.

## When it runs

Changed methods come first, at most four methods per save. A method that did not change is not asked about
again in the same session. The project is read when the extension starts, so that the first save already has an
earlier version to compare with; changes made while VS Code was closed are not seen as changes.

## Limits

- Methods whose result depends on something the interpreter cannot follow (streams, lambdas, values the
  analyzer hides) have no cases. Questions about them rest on the ordinary facts.
- A finding of generated code is unreviewed. It can be wrong, and is labelled that way.

## Trying it

`npm run questions` in `core/` shows the questions for five sample changes with the real model.
`--compare` also runs the earlier way of asking. `--case <id>` picks a case, `--list` shows them.
