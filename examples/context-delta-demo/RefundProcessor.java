package demo;

public class RefundProcessor {

    private final Payments payments;

    public RefundProcessor(Payments payments) {
        this.payments = payments;
    }

    public void processRefund(String orderId, boolean approved) {
        payments.refund(orderId);
    }
}

interface Payments {
    void refund(String orderId);
}