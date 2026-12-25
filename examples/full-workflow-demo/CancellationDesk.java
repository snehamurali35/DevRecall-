package demo;

public class CancellationDesk {
    private static final int FREE_HOURS = 24;

    private final AppointmentRepository appointments;
    private final PaymentGateway payments;

    public CancellationDesk(AppointmentRepository appointments, PaymentGateway payments) {
        this.appointments = appointments;
        this.payments = payments;
    }
    public void cancel(Appointment appointment) {
        if (appointment.isCancelled()) {
            return;
        }
        appointment.setCancelled(true);
        appointments.save(appointment);
        if (appointment.getHoursUntilStart() >= FREE_HOURS) {
            payments.refund(appointment);
        }
    }
}
