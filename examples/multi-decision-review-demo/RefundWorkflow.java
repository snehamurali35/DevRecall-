package demo;

public class RefundWorkflow {
    private final RefundProcessor processor;
    private final Approvals approvals;

    public RefundWorkflow(RefundProcessor processor, Approvals approvals) {
        this.processor = processor;
        this.approvals = approvals;
    }

    public void requestRefund(String orderId) {
        processor.processRefund(orderId, approvals.isApproved(orderId));
    }
}

interface Approvals {
    boolean isApproved(String orderId);
}
