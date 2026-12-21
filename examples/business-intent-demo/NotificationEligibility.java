package demo;

public class NotificationEligibility {
    public boolean canReceive(Membership member, boolean optedIn) {
        return optedIn && member.isActive();
    }
}
