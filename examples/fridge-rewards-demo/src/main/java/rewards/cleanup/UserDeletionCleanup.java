package rewards.cleanup;

import java.util.ArrayList;
import java.util.List;
import rewards.dynamo.HistoryTable;
import rewards.dynamo.StatsTable;
import rewards.model.HistoryKey;
import rewards.model.HistoryPage;
import rewards.model.UserPointsHistoryItem;

/** Removes the reward data of a deleted user. */
public class UserDeletionCleanup {
    private static final int BATCH_SIZE = 25;

    private final HistoryTable history;
    private final StatsTable stats;

    public UserDeletionCleanup(HistoryTable history, StatsTable stats) {
        this.history = history;
        this.stats = stats;
    }

    public String handle(String userId) {
        if (userId == null) {
            return "skipped: missing userId";
        }
        deletePointsHistory(userId);
        stats.delete(userId);
        return "deleted";
    }

    public void deletePointsHistory(String userId) {
        HistoryKey startKey = null;
        do {
            HistoryPage page = history.query(userId, startKey);
            List<HistoryKey> keys = new ArrayList<>();
            for (UserPointsHistoryItem item : page.getItems()) {
                keys.add(new HistoryKey(item.getUserId(), item.getAwardId()));
            }
            for (int i = 0; i < keys.size(); i += BATCH_SIZE) {
                history.batchDelete(keys.subList(i, Math.min(i + BATCH_SIZE, keys.size())));
            }
            startKey = page.getLastEvaluatedKey();
        } while (startKey != null);
    }
}
