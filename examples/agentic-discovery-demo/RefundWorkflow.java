package demo;

public class RefundWorkflow {

    private RefundProcessor processor;

    public void requestRefund(String orderId, boolean approved) {

        if (approved) {
            processor.refund(orderId);
        }
    }
}