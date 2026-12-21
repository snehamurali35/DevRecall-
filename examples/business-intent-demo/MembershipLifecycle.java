package demo;

public class MembershipLifecycle {
    public void deactivate(Membership member) {
        member.setActive(false);
    }
}
