package rewards.dynamo;

import rewards.model.StatsUpdate;

/** The UserActionStats table. */
public interface StatsTable {
    void update(StatsUpdate update);

    void delete(String userId);
}
