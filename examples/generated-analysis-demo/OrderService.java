package demo;

public class OrderService {
    private final OrderRepository orders;

    public OrderService(OrderRepository orders) {
        this.orders = orders;
    }

    public void cancel(Order order, OrderStatus cancelled) {
        order.setArchived(true);
        orders.save(order);
    }
}
