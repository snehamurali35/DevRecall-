package demo;

public class OrderRepository {
    private final OrderData data;

    public OrderRepository(OrderData data) {
        this.data = data;
    }

    public java.util.List<String> findVisible(String ownerId) {
        return data.findAll();
    }
}

interface OrderData {
    java.util.List<String> findByOwner(String ownerId);
    java.util.List<String> findAll();
}
