package rewards.model;

/** What a user can earn points for, and the counter that goes up. */
public enum ActionType {
    FRIDGE_CLEANED(15, "cleanedCount"),
    FRIDGE_FILLED(10, "filledCount"),
    FRIDGE_REPAIRED(25, "repairedCount"),
    FRIDGE_REPORTED_DIRTY(5, "reportedDirtyCount"),

    FRIDGE_REPORT(5, "fridgeReportCount");

    private final int points;
    private final String actionCountName;

    ActionType(int points, String actionCountName) {
        this.points = points;
        this.actionCountName = actionCountName;
    }

    public int getPoints() {
        return points;
    }

    public String getActionCountName() {
        return actionCountName;
    }
}
