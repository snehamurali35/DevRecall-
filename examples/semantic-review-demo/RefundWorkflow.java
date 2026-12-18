// Parser-only demonstration. No payment provider implementation is present.
package demo;

public class RefundWorkflow {
    private final PaymentGateway paymentGateway;
    private final OrderEvents orderEvents;

    public RefundWorkflow(PaymentGateway paymentGateway, OrderEvents orderEvents) {
        this.paymentGateway = paymentGateway;
        this.orderEvents = orderEvents;
    }

    public void refund(String orderId) {
        paymentGateway.refund(orderId);
        orderEvents.publishRefunded(orderId);
    }

    interface PaymentGateway { void refund(String orderId); }
    interface OrderEvents { void publishRefunded(String orderId); }
}
