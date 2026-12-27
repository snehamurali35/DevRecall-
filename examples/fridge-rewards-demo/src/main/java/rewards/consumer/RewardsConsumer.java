package rewards.consumer;

import java.util.List;
import java.util.Map;
import rewards.model.ActionType;
import rewards.model.StatusReport;
import rewards.support.Metrics;

/** Handles "fridge report updated" events. */
public class RewardsConsumer {
    private final ReportParser parser;
    private final Rules rules;
    private final RewardsWriter writer;
    private final Metrics metrics; 

    public RewardsConsumer(ReportParser parser, Rules rules, RewardsWriter writer, Metrics metrics) {
        this.parser = parser;
        this.rules = rules;
        this.writer = writer;
        this.metrics = metrics;
    }

    public String handle(Map<String, String> detail) {
        try {
            StatusReport newReport = parser.parseReport(detail.get("newReport"));
            StatusReport previousReport = parser.parseReport(detail.get("previousReport"));
            return processReport(newReport, previousReport);
        } catch (IllegalArgumentException e) {
            return "skipped: invalid data";
        }
    }

    public String processReport(StatusReport newReport, StatusReport previousReport) {
        if (newReport == null) {
            return "skipped: new report is null";
        }
        if (newReport.getUserId() == null) {
            return "skipped: user id is null";
        }
        if (newReport.sameAs(previousReport)) {
            return "skipped: new and old report are the same"; 
        }
        String userId = newReport.getUserId();
        String awardId = "AWARD#STATUS_UPDATE#FRIDGE#" + newReport.getFridgeId() + "#TS#" + newReport.getEpochTimestamp();
        List<ActionType> awards = rules.getFridgeReportAwards(newReport, previousReport);
        if (!writer.writeUserPointsHistory(userId, awardId, newReport, awards)) {
            return "skipped: duplicate";
        }
        writer.updateUserActionStats(userId, awards);
        return "awarded";
    }
}
