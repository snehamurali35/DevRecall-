package rewards.notes;

import java.util.ArrayList;
import java.util.List;
import rewards.dynamo.HistoryTable;
import rewards.model.HistoryKey;
import rewards.model.HistoryPage;
import rewards.model.UserPointsHistoryItem;

/** Reads what the rewards consumer wrote. */
public class FridgeInfoQueries {
    private final HistoryTable history;

    public FridgeInfoQueries(HistoryTable history) {
        this.history = history; 
    }

    public NotesPage returnFridgeReportNotes(int limit, HistoryKey startKey) {
        HistoryPage page = history.scan(limit, startKey);
        List<ReportNote> notes = new ArrayList<>();
        for (UserPointsHistoryItem item : page.getItems()) {
            notes.add(new ReportNote(item.getAwardId(), item.getNewReport(), item.getActionTypes(), item.getPoints()));
        }
        return new NotesPage(notes, page.getLastEvaluatedKey());
    }
}
