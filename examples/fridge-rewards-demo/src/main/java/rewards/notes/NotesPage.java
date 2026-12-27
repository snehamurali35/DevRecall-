package rewards.notes;

import java.util.List;
import rewards.model.HistoryKey;

public record NotesPage(List<ReportNote> items, HistoryKey lastEvaluatedKey) {
}
