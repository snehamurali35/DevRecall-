# DevRecall: source verification milestone

The new path is additive: the original deployment replica check and existing
schemaVersion 1 decision files remain supported. Existing conflicting or
unidentified decisions are not rewritten automatically.

## Building and testing

From the DevRecall repository:

```sh
cd analyzer
mvn clean test-compile
mvn exec:java -Dexec.mainClass=com.devrecall.VerificationSmokeTest -Dexec.classpathScope=test
mvn exec:java -Dexec.mainClass=com.devrecall.SourceFactsSmokeTest -Dexec.classpathScope=test
cd ../core
npm test
cd ../extension
npm run compile
```

The standalone Java smoke classes use explicit assertions and are run by the
commands above (they are not JUnit suites).

Restart the Extension Development Host and open `examples/demo-service` as a
workspace. Review `fixtures/OrderService.java`, a standalone parser fixture,
not a compiled Spring Boot service. The expected detection is
`MULTIPLE_PERSISTENCE_CALLS`. If a generated answer about jointly successful
writes proposes an explicit annotation check, confirm monitoring it only if
that is your intended implementation constraint. It should be stored as:

```json
{
  "check": "annotation-presence",
  "operator": "eq",
  "expected": true,
  "target": {
    "annotation": "org.springframework.transaction.annotation.Transactional"
  }
}
```

Remove the explicit `@Transactional` annotation and save. The verifier should
report expected true, actual false, VIOLATED. Restore it to satisfy the
condition. The local model may choose a different question or no check;
the deterministic smoke tests verify the check independently of AI.

## Responsibilities and limits

- Analyzer collects reusable lexical method facts; known-risk detectors can
  emit evidence using those facts. The persistence call detector is a naming
  heuristic, not a resolved call graph.
- The AI interprets cataloged evidence and proposes intent questions. The
  registry limits executable check types; the developer confirms the intent
  and proposed check.
- An explicit annotation on the method or declaring class is a structural
  safeguard, not proof of atomicity, rollback, Spring proxy interception,
  inheritance, or the absence of other transaction mechanisms.
- The decision record distinguishes the confirmed requirement and monitored
  assumption, and carries origin and concise evidence. The fingerprint tracks
  the observed evidence snapshot, not a permanent cross-refactor identity.
- Duplicate accepted decisions with the same known concern identity are
  rejected. Legacy entries without considerationId are preserved; explicit
  revision and dismissal workflows are not yet implemented.
- Source verification does not depend on the original detector continuing to
  fire. Missing/ambiguous method identity is UNKNOWN, not SATISFIED.
- Background question generation is still restricted to local Ollama and is
  queued separately from historical verification. Pending questions remain
  in memory. The existing manual AI path is unchanged.
- General-purpose AI discovery is the next layer. This milestone exposes
  method facts and reserves an origin field, but does not yet run AI on
  uncataloged risks or automatically learn detectors. That layer should
  enforce privacy controls, evidence grounding, stable concern identities,
  feedback persistence and a question budget before it is enabled.
