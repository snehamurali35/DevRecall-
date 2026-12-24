package demo;

public class Appointment {
    private int hoursUntilStart;
    private boolean cancelled;

    public int getHoursUntilStart() {
        return hoursUntilStart;
    }

    public void setHoursUntilStart(int hoursUntilStart) {
        this.hoursUntilStart = hoursUntilStart;
    }

    public boolean isCancelled() {
        return cancelled;
    }

    public void setCancelled(boolean cancelled) {
        this.cancelled = cancelled;
    }
}
