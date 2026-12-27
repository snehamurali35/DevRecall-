package rewards.notes;

import java.util.List;
import rewards.model.ActionType;
import rewards.model.StatusReport;

public record ReportNote(String awardId, StatusReport newReport, List<ActionType> actionTypes, int points) {
}
