package demo;

public class OrderCloser {
    private final OrderStore store;

    public OrderCloser(OrderStore store) {
        this.store = store;
    }

    public void close(Order order) {
        order.setPhase(OrderPhase.SETTLED);
        store.save(order);
    }
}
