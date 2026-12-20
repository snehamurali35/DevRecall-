package demo;

// Fixture contract only; no actual database or payment operations.
public interface PaymentRepository {
    void save(String paymentId);
}
