package rewards.notes;

import rewards.model.HistoryKey;

/** Returns fridge reports and their points, page by page. */
public class ReportNotesApi {
    private static final int MAX_LIMIT = 100;

    private final FridgeInfoQueries queries;
    private final PageToken tokens;

    public ReportNotesApi(FridgeInfoQueries queries, PageToken tokens) {
        this.queries = queries;
        this.tokens = tokens;
    }

    public ApiResponse handle(int limit, String nextToken) {
        if (limit < 1 || limit > MAX_LIMIT) {
            return badRequest();
        }
        HistoryKey startKey;
        try {
            startKey = tokens.decodeKey(nextToken);
        } catch (IllegalArgumentException e) {
            return badRequest();
        }
        NotesPage page = queries.returnFridgeReportNotes(limit, startKey);
        return new ApiResponse(200, page.items(), tokens.encodeKey(page.lastEvaluatedKey()), null);
    }

    private ApiResponse badRequest() {
        return new ApiResponse(400, null, null, "Provide a limit from 1 to 100 and a valid nextToken");
    }
}
