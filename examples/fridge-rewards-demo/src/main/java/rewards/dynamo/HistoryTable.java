package rewards.dynamo;

import java.util.List;
import rewards.model.HistoryKey;
import rewards.model.HistoryPage;
import rewards.model.UserPointsHistoryItem;

/** The UserPointsHistory table. */
public interface HistoryTable {
    /** Throws ConditionalCheckFailedException when a row with this userId and awardId exists. */
    void putIfAbsent(UserPointsHistoryItem item);

    HistoryPage query(String userId, HistoryKey startKey);

    HistoryPage scan(int limit, HistoryKey startKey);

    /** Takes at most 25 keys. Returns the keys that were not deleted. */
    List<HistoryKey> batchDelete(List<HistoryKey> keys);
}
