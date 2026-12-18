// Static-analysis fixture only. Not compiled or run by the Spring Boot sample.
// The names represent possible persistence writes, not actual database operations.
package com.example.demoservice.fixtures;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class OrderService {
    private final OrderRepository orderRepository;
    
    private final AuditRepository auditRepository;

    public OrderService(OrderRepository orderRepository, AuditRepository auditRepository) {
        this.orderRepository = orderRepository;
        this.auditRepository = auditRepository;
    }
    @Transactional
    public void createOrder(String orderId) {
        orderRepository.save(orderId);
        auditRepository.save(orderId);
    }

    public interface OrderRepository { void save(String orderId); }
    public interface AuditRepository { void save(String orderId); }
}
