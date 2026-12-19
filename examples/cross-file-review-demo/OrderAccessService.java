package demo;

public class OrderAccessService {
    private final OrderRepository repository;

    public OrderAccessService(OrderRepository repository) {
        this.repository = repository;
    }

    public java.util.List<String> visibleOrders(String ownerId) {
        return repository.findVisible(ownerId);
    }
}
