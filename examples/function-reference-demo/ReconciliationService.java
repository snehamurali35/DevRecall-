package demo;

public class ReconciliationService {
    private PaymentRepository paymentRepository;

    public void reconcile(String paymentId, boolean approved) {
        if (approved) {
            paymentRepository.save(paymentId);
        }
    }
}
