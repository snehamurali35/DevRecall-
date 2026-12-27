package rewards.model;

import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;

/** Changes to one row of the UserActionStats table. The database applies them in one step. */
public class StatsUpdate {
    private final String userId;
    private final Map<String, Integer> counters = new LinkedHashMap<>();
    private int totalPoints;
    private Instant lastUpdated;

    public StatsUpdate(String userId) {
        this.userId = userId;
    }

    /** Adds to a counter. A counter that does not exist yet starts at 0. */
    public void add(String counter, int amount) {
        counters.merge(counter, amount, Integer::sum);
    }

    public boolean contains(String counter) {
        return counters.containsKey(counter);
    }

    public String getUserId() {
        return userId;
    }

    public Map<String, Integer> getCounters() {
        return counters;
    }

    public int getTotalPoints() {
        return totalPoints;
    }

    public void setTotalPoints(int totalPoints) {
        this.totalPoints = totalPoints;
    }

    public Instant getLastUpdated() {
        return lastUpdated;
    }

    public void setLastUpdated(Instant lastUpdated) {
        this.lastUpdated = lastUpdated;
    }
}
