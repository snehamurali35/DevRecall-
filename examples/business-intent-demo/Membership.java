package demo;

// Local fixture: no persistence, credentials, or real user data.
public class Membership {
    private boolean active = true;
    public boolean isActive() { return active; }
    public void setActive(boolean active) { this.active = active; }
}
