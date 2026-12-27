package rewards.notes;

import java.util.List;

public record ApiResponse(int statusCode, List<ReportNote> items, String nextToken, String error) {
}
