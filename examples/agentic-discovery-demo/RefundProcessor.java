package demo;

public class RefundProcessor {

    private PaymentGateway payments;

    public void refund(String fundOrderId) {
        payments.refund(refundOrderId);
    }
 
    interface PaymentGateway {
        void refund(String orderId);
    }
}