# What is saved with a decision

A decision that comes from a question has a `contract` in `decisions.json`. `DecisionBuilder.ts` builds it when the answer is picked,
the types are in `Decision.ts`. Nothing in it depends on a list of topics, so any kind of logic fits.

| Part | Holds |
| --- | --- |
| `intent` | the selected answer, its rule and the reason |
| `discovery` | the concern, question and explanation, every answer with the selected one marked, the evidence, what the agent looked into (generated functions, inputs, results), and what the method did on example inputs. `change` names the change it came from, all decisions found in that change and the lines this one shows in; decisions with the same `change.id` belong together |
| `scope` | the statements the decision is about, with all their conditions, values and lines; what they read; what else the method does |
| `implementation` | the code the question was about and the whole method, before the change too when there was one |
| `baseline` | whether that code followed the decision: `satisfied`, `violated` or `unknown` |
| `links` | methods around it as guard, producer, consumer, configuration or context |

- The rule is what counts. The code is a record of how it was.
- `baseline` comes from a run or from the exact condition in the code. When only the model said so, it is `unknown`.
- When it is not certain which statement a rule means, `scope.resolved` is false and `scope.unresolved` says why.
- `discoveryContext` next to it holds what was shown and picked: question, answers, citations with their source, example. The review of a change
  gets the question and the picked answer from there. It is part of the review key, so a decision with another context is reviewed again.
- Decisions saved before have no `contract`. They stay as they are, and nothing is filled in afterwards.
- Values that look like secrets are hidden. Neither record is part of the prompt that may go to a cloud provider.

**DevRecall: Show Saved Decisions** opens a decision with all of this. A warning has the button **See this decision**.
Verification does not use the contract yet.

## Checks

A decision made by picking an answer has a `check`: what later code is searched for (`checks`), the lines the answer rested on (`evidence`), whether the code did it at some point (`held`) and where it was last seen (`files`).
At every save DevRecall looks these up in the project:

- It holds: nothing is shown, and the local model is not asked.
- It is broken: a warning that says what the code does now. The local model is not asked.
- It is not built yet: no warning until the code did it once.
- The code does not show it: the local model reviews it as before. When there is nothing to review, a note is shown.

A decision with the status `observed` is a clear rule that DevRecall read from the code. Nobody confirmed it, so a change against it gives a note, never a warning.
