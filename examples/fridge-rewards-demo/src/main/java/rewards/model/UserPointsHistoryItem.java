package rewards.model;

import java.time.Instant;
import java.util.List;

/** One row of the UserPointsHistory table: what one report earned. */
public class UserPointsHistoryItem {
    private String userId;
    private String awardId;
    private StatusReport newReport;
    private List<ActionType> actionTypes;
    private int points;
    private long occurredAt;
    private Instant createdAt;

    public String getUserId() {
        return userId;
    }

    public void setUserId(String userId) {
        this.userId = userId;
    }

    public String getAwardId() {
        return awardId;
    }

    public void setAwardId(String awardId) {
        this.awardId = awardId;
    }

    public StatusReport getNewReport() {
        return newReport;
    }

    public void setNewReport(StatusReport newReport) {
        this.newReport = newReport;
    }

    public List<ActionType> getActionTypes() {
        return actionTypes;
    }

    public void setActionTypes(List<ActionType> actionTypes) {
        this.actionTypes = actionTypes;
    }

    public int getPoints() {
        return points;
    }

    public void setPoints(int points) {
        this.points = points;
    }

    public long getOccurredAt() {
        return occurredAt;
    }

    public void setOccurredAt(long occurredAt) {
        this.occurredAt = occurredAt;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public void setCreatedAt(Instant createdAt) {
        this.createdAt = createdAt;
    }
}
