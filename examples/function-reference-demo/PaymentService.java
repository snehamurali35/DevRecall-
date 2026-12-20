package demo;

public class PaymentService {
    private PaymentRepository paymentRepository;

    public void complete(String paymentId) {
        paymentRepository.save(paymentId);
    }
}
