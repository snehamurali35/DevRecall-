package rewards.model;

import java.util.List;

/** Some rows, and the key to go on from. The key is null on the last page. */
public class HistoryPage {
    private final List<UserPointsHistoryItem> items;
    private final HistoryKey lastEvaluatedKey;

    public HistoryPage(List<UserPointsHistoryItem> items, HistoryKey lastEvaluatedKey) {
        this.items = items;
        this.lastEvaluatedKey = lastEvaluatedKey;
    }

    public List<UserPointsHistoryItem> getItems() {
        return items;
    }

    public HistoryKey getLastEvaluatedKey() {
        return lastEvaluatedKey;
    }
}
