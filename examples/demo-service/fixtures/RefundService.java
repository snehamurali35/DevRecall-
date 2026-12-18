// Static analysis fixture. No real payment provider or persistence implementation.
package com.example.demoservice.fixtures;

public class RefundService {
    private final PaymentGateway paymentGateway;
    private final OrderEvents orderEvents;

    public RefundService(PaymentGateway paymentGateway, OrderEvents orderEvents) {
        this.paymentGateway = paymentGateway;
        this.orderEvents = orderEvents;
    }

    public void processRefund(String orderId) {
        if (orderId == null) {
            return;
        }
    
        paymentGateway.refund(orderId);
        paymentGateway.refund(orderId);
        orderEvents.publishRefunded(orderId);
    }

    interface PaymentGateway { void refund(String orderId); }
    interface OrderEvents { void publishRefunded(String orderId); }
}
