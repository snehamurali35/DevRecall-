package demo;

import java.util.List;

public class RefundJob {
    private final OrderRepository orders;
    private final RefundQueue queue;

    public RefundJob(OrderRepository orders, RefundQueue queue) {
        this.orders = orders;
        this.queue = queue;
    }

    public void enqueuePending(OrderStatus cancelled) {
        List<Order> pending = orders.findByStatus(cancelled);
        queue.addAll(pending);
    }
}
