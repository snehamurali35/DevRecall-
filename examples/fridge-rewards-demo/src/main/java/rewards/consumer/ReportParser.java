package rewards.consumer;

import java.util.Map;
import rewards.model.StatusReport;
import rewards.support.Json;

/** Reads a report from the event. */
public class ReportParser {
    private final Json json;

    public ReportParser(Json json) {
        this.json = json;
    }

    public StatusReport parseReport(String raw) {
        if (raw == null || raw.isEmpty() || raw.equals("<null>")) {
            return null;
        }
        Map<String, Object> data = json.read(raw);
        StatusReport report = new StatusReport();
        report.setFridgeId(required(data, "fridgeId"));
        report.setEpochTimestamp(Long.parseLong(required(data, "epochTimestamp")));
        report.setCondition(required(data, "condition"));
        report.setFoodPercentage(Integer.parseInt(required(data, "foodPercentage")));
        report.setUserId((String) data.get("userId"));
        report.setNote((String) data.get("note"));
        return report;
    }

    private String required(Map<String, Object> data, String field) {
        Object value = data.get(field);
        if (value == null) {
            throw new IllegalArgumentException("Missing mandatory field " + field);
        }
        return value.toString();
    }
}
