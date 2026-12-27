package rewards.model;

import java.util.Objects;

/** What a user reported about a fridge. The condition is "good", "dirty" or "out of order". */
public class StatusReport {
    private String fridgeId;
    private long epochTimestamp;
    private String condition;
    private int foodPercentage;
    private String userId;
    private String note;

    public String getFridgeId() {
        return fridgeId;
    }

    public void setFridgeId(String fridgeId) {
        this.fridgeId = fridgeId;
    }

    public long getEpochTimestamp() {
        return epochTimestamp;
    }

    public void setEpochTimestamp(long epochTimestamp) {
        this.epochTimestamp = epochTimestamp;
    }

    public String getCondition() {
        return condition;
    }

    public void setCondition(String condition) {
        this.condition = condition;
    }

    public int getFoodPercentage() {
        return foodPercentage;
    }

    public void setFoodPercentage(int foodPercentage) {
        this.foodPercentage = foodPercentage;
    }

    public String getUserId() {
        return userId;
    }

    public void setUserId(String userId) {
        this.userId = userId;
    }

    public String getNote() {
        return note;
    }

    public void setNote(String note) {
        this.note = note;
    }

    public boolean sameAs(StatusReport other) {
        return other != null && fridgeId.equals(other.fridgeId) && epochTimestamp == other.epochTimestamp && condition.equals(other.condition)
                && foodPercentage == other.foodPercentage && Objects.equals(userId, other.userId) && Objects.equals(note, other.note);
    }
}
