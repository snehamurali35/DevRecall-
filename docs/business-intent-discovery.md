# Business intent and shared data discovery (experimental)

This upgrade is based on the uploaded devrecall-latest.zip with reference-search hardening.
It adds reusable lexical facts, not application-specific detectors.

## Evidence and dependencies

* JavaParser extracts declared-type property reads/writes from explicit fields,
  unique typed parameters/locals, JavaBean-style accessors, and observed assignments.
  It also records bounded guards, assignments/local initializers, invocation arguments,
  return expressions, conditional expressions, switches, loop conditions, and exception paths.
  Comments and values that look like secrets are hidden. No runtime dispatch, aliases,
  database columns, actual query semantics, or framework interception are proven.
* A data key is a candidate qualified declared type and property, e.g. `demo.Membership#active`.
  Getter/setter inference is a naming convention, not proof of implementation.
  Chained/unresolved receivers, complex shadowing, lambdas, anonymous classes and inferred
  types are not resolved. The index remains limited to Java files within its scan budget.
* The agent can query exact keys observed in an allowed method via `data_users`,
  `data_readers`, and `data_writers`. It seeds one relevant property per anchor before
  optional tool calls, verifies retrieved files, and attempts additional bounded
  caller/reference retrieval. Related facts are assigned Mx.Tn IDs with provenance.
* A human-confirmed semantic decision stores dataKeys derived only from cited observations.
  The index maintains data-key->method usages and maps currently matching files to decisions.
  At confirmation it captures up to 12 shared-property method snapshots plus cited provenance
  and existing call-graph dependencies. Old linked files remain associated after accesses disappear.
* Current uses in new files can select the same decision, but lack a recorded historical baseline;
  results are advisory possible current conflicts, not proven regressions. Newly found uses are not
  automatically promoted to the saved baseline. Explicit confirmation is still required to revise
  a developer's remembered decision. Removed entire files/methods may be reported unavailable;
  there is no general deleted-file watcher or runtime whole-program dataflow analysis.
* Historical review receives current/added/removed business facts and explicit read/write count
  deltas when extraction coverage permits. Partial or legacy coverage does not prove absence.
  A value-only change is invisible for decisions recorded without values; no invented before/after values.
  The existing deterministic checks remain unchanged.

## Questions

Eligible methods are processed in batches of three, with up to five distinct questions from
each batch. There is no three-question file-wide cap in ReviewService. A method can produce
more than one concern; duplicate keys and exact question text are suppressed, decisions suppress
only the matching concern. Existing high-confidence/citation/option validation still applies.
Automatic generation keeps the existing on-save queue and Review Questions notification.
The current presenter handles the accepted questions sequentially. Pending questions are in-memory,
not a persistent dedicated UI. Large files can take several sequential local model calls.
Evidence and per-batch response budgets still apply, so completeness is not guaranteed.

## Test

Core: `cd core && npm test`.
Actual Java integration: `cd core && node --test test/analyzer-context.integration.mjs`
(after building core). Java smoke test: `cd analyzer && mvn test-compile exec:java -Dexec.mainClass=com.devrecall.SourceFactsSmokeTest -Dexec.classpathScope=test`.
Extension: `cd extension && npm run compile`.

Open examples/business-intent-demo as a workspace in the Extension Development Host.
Enable Experimental Discovery, Agentic Discovery, Semantic Verification and local Ollama.
Save MembershipLifecycle.java. Look for:
- Data access WRITE demo.Membership#active
- Related data facts from ReportAccess or NotificationEligibility
- Cited M1.Tn evidence plus dataKeys and dependencies after confirming a relevant question.

Do not confirm a made-up or irrelevant intent merely to exercise the tool. For example, a
valid business rule would be that an inactive membership cannot download reports. If the AI
asks about that rule and the developer confirms it with cited property evidence:
1. Remove the `member.isActive()` check from ReportAccess.canDownload (return organizationMember).
2. Save, check affected decision IDs and the data-related delta / historical potential-conflict.
3. Revert and restore the guard; false warnings should clear on equivalent saved facts.
4. Add a new related Java consumer using Membership.isActive(); save and check candidate selection.
   This is a current-conflict review without an original baseline.
5. Separately save PricingPolicy.java; the analyst sees the discount and multiplication expressions,
   independent of persistence or access-control patterns. If a valid calculation intent is confirmed,
   change the return to `base * taxMultiplier - discount` and check for added/removed expression facts.

No guarantee that a particular local model asks the intended question or successfully judges a
conflict. Evaluate precision/recall on real developer-confirmed examples.
