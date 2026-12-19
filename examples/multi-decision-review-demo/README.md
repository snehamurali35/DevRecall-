# Test multi-decision historical verification

Open this folder as the root in the Extension Development Host with trusted
workspace, local Ollama enabled and Experimental Semantic Verification on.
Turn Experimental Discovery off for this test to isolate historical review.
The four preseeded requirements are illustrative legacy decisions, not fabricated
historical baselines (there is no claimed before/after snapshot).

Change only the body of RefundProcessor.processRefund from the original code to:

    public void processRefund(String orderId, boolean approved) {
        events.publishRefunded(orderId);
        payments.refund(orderId);
        payments.refund(orderId);
    }

Save RefundProcessor.java. Expect the Debug Console to list all four affected
decision IDs, review batches of at most two and completed/total counts. The
first three requirements are plausible conflicts from the visible Java facts
(approval gate removed, duplicate call, event call moved before the refund).
The fourth asks about duplicate completion-event calls: only one is visible,
so no conflict is apparent from that method. The model may still correctly
judge evidence insufficient rather than produce a warning.

A valid outcome for each review is required, not four warnings. Invalid,
missing, stale or provider-error results do not count as completed.
Restore the fixture afterward.

No application or payment operation is run. The source is only a static fixture.
