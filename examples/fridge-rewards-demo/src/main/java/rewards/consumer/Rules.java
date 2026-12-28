package rewards.consumer;

import java.util.ArrayList;
import java.util.List;
import rewards.model.ActionType;
import rewards.model.StatusReport;

/** Which actions a report is rewarded for. */
public class Rules {

    public List<ActionType> getFridgeReportAwards(StatusReport newReport, StatusReport previousReport) {
        List<ActionType> awards = new ArrayList<>();
        if (previousReport == null) {
            awards.add(ActionType.FRIDGE_REPORT);
            return awards;
        }
        if (newReport.getFoodPercentage() > previousReport.getFoodPercentage()) {
            awards.add(ActionType.FRIDGE_FILLED);
        }
        if (previousReport.getCondition().equals("dirty") && newReport.getCondition().equals("good")) {
            awards.add(ActionType.FRIDGE_CLEANED);
        }
        if (previousReport.getCondition().equals("out of order") && newReport.getCondition().equals("good")) {
            awards.add(ActionType.FRIDGE_REPAIRED);
        } 
        if (!previousReport.getCondition().equals("dirty") && newReport.getCondition().equals("dirty")) {
            awards.add(ActionType.FRIDGE_REPORTED_DIRTY);
        }
       
        awards.add(ActionType.FRIDGE_REPORT);
        return awards;
    }
}