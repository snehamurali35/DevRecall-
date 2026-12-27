package rewards.model;

/** The key of a row in the UserPointsHistory table. */
public record HistoryKey(String userId, String awardId) {
}
