package demo;

import java.util.List;

public class ReminderJob {
    private final Mailer mailer;

    public ReminderJob(Mailer mailer) {
        this.mailer = mailer; 
    }

    public void remind(List<Appointment> tomorrow) {
        for (Appointment appointment : tomorrow) {
            if (appointment.isCancelled()) {
                continue;
            } 
            mailer.sendReminder(appointment);
        }
    }
}
