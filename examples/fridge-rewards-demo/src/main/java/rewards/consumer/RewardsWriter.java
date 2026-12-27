package rewards.consumer;

import java.time.Clock;
import java.util.List;
import rewards.dynamo.ConditionalCheckFailedException;
import rewards.dynamo.HistoryTable;
import rewards.dynamo.StatsTable;
import rewards.model.ActionType;
import rewards.model.StatsUpdate;
import rewards.model.StatusReport;
import rewards.model.UserPointsHistoryItem;

/** Writes both tables. */
public class RewardsWriter {
    private final HistoryTable history;
    private final StatsTable stats;
    private final Clock clock;

    public RewardsWriter(HistoryTable history, StatsTable stats, Clock clock) {
        this.history = history;
        this.stats = stats;
        this.clock = clock;
    }

    /** Returns false when this award was written before. */
    public boolean writeUserPointsHistory(String userId, String awardId, StatusReport newReport, List<ActionType> awards) {
        int total = 0;
        for (ActionType action : awards) {
            total += action.getPoints();
        }
        UserPointsHistoryItem item = new UserPointsHistoryItem();
        item.setUserId(userId);
        item.setAwardId(awardId);
        item.setNewReport(newReport);
        item.setActionTypes(awards);
        item.setPoints(total);
        item.setOccurredAt(newReport.getEpochTimestamp());
        item.setCreatedAt(clock.instant());
        try {
            history.putIfAbsent(item);
            return true;
        } catch (ConditionalCheckFailedException e) {
            return false;
        }
    }

    public void updateUserActionStats(String userId, List<ActionType> awards) {
        StatsUpdate update = new StatsUpdate(userId);
        int total = 0;
        for (ActionType action : awards) {
            total += action.getPoints();
            update.add(action.getActionCountName(), 1);
        }
        for (ActionType action : ActionType.values()) {
            if (!update.contains(action.getActionCountName())) {
                update.add(action.getActionCountName(), 0);
            }
        }
        update.setTotalPoints(total);
        update.setLastUpdated(clock.instant());
        stats.update(update);
    }
}
