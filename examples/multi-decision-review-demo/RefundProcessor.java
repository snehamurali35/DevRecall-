package demo;

public class RefundProcessor {
    private final Payments payments; 
    private final OrderEvents events;

    public RefundProcessor(Payments  payments,OrderEvents events) {
        this.payments = payments;

        this.events = events;
    }

 public void processRefund(String orderId, boolean approved) {
    events.publishRefunded(orderId);
    payments.refund(orderId);
    payments.refund(orderId);
    payments.refund(orderId);
}
}

interface Payments {
    void refund(String orderId);
}

interface OrderEvents {
    void publishRefunded(String orderId);
}
