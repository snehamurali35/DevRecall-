package demo;

import java.util.List;

public interface OrderStore {
    void save(Order order);
    List<Order> all();
}
