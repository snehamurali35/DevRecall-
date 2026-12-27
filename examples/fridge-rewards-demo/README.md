# Fridge rewards demo

Your Python rewards service, modelled in Java because DevRecall reads Java: 22 files under `src/main/java/rewards`.
Names and behavior stay close to the original. Logging, the choice of LocalStack or AWS, and the hello-world stub are left out.

| Python | Java |
| --- | --- |
| rewards consumer, `app.py` | `consumer/RewardsConsumer` |
| `rules.py` | `consumer/Rules`, `consumer/ReportParser`, `model/ActionType` |
| `dynamo.py` | `consumer/RewardsWriter` |
| user deletion cleanup, `app.py` | `cleanup/UserDeletionCleanup` |
| report notes API, `app.py` | `notes/ReportNotesApi`, `notes/PageToken` |
| `fridge_info_queries.py` | `notes/FridgeInfoQueries` |
| DynamoDB client | `dynamo/HistoryTable`, `dynamo/StatsTable` |

| Table | Written by | Read by | Deleted by |
| --- | --- | --- | --- |
| UserPointsHistory | `RewardsWriter` | `FridgeInfoQueries`, `UserDeletionCleanup` | `UserDeletionCleanup` |
| UserActionStats | `RewardsWriter` | | `UserDeletionCleanup` |

Start it with the launch configuration **Run Extension (fridge rewards demo)**. DevRecall's settings are already on in this folder.
Nothing has to run, DevRecall only reads the code. After each save wait for its result before the next one.
Qwen's words differ from run to run. If the message about new questions is gone, open them from the status bar at the bottom left.

## 1. Record why the code works as it does

In each file type a space at the end of a line, save, and answer the questions before you go on. The reasons are yours to choose.
The later steps need a decision about the part on the right. If it was not asked about, save the file once more.

| File | Needed later |
| --- | --- |
| `consumer/Rules.java` | food above 0 earns `FRIDGE_FILLED` (step 2) |
| `consumer/RewardsConsumer.java` | the stats are updated only when the history row is new (step 3) |
| `notes/FridgeInfoQueries.java` | a note shows the report that was stored (step 4) |

## 2. One save breaks a decision and adds something new

Today a report earns `FRIDGE_FILLED` whenever there is food, also when somebody took some out. In this step the food has to go up.
The same save also rewards reporting a dirty fridge, which a note in `rules.py` asks about.

First add this line to `model/ActionType.java`, before `FRIDGE_REPORT`, and save:

```java
    FRIDGE_REPORTED_DIRTY(5, "reportedDirtyCount"),
```

Then replace the method in `consumer/Rules.java` and save:

```java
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
```

Expected: a warning about the food rule, and nothing yet about the dirty fridge. Click **Change the decision** and choose a new intent.
Then a question about `FRIDGE_REPORTED_DIRTY` follows. In `decisions.json` the old rule is `superseded`.

## 3. A mistake in another file, together with something harmless

Replace `processReport` in `consumer/RewardsConsumer.java` and save. A repeated event now raises the stats a second time:

```java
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
        writer.writeUserPointsHistory(userId, awardId, newReport, awards);
        writer.updateUserActionStats(userId, awards);
        metrics.count("rewards.awarded", awards.size());
        return "awarded";
    }
```

Expected: a warning about the duplicate. Click **Fix the code**, then put the check back, keep the new metric, and save:

```java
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
        metrics.count("rewards.awarded", awards.size());
        return "awarded";
    }
```

Expected: the entry in Problems disappears, and a question about `metrics.count` follows.

## 4. One class writes, another one reads

Replace `writeUserPointsHistory` in `consumer/RewardsWriter.java` and save. It no longer stores the report:

```java
    public boolean writeUserPointsHistory(String userId, String awardId, StatusReport newReport, List<ActionType> awards) {
        int total = 0;
        for (ActionType action : awards) {
            total += action.getPoints();
        }
        UserPointsHistoryItem item = new UserPointsHistoryItem();
        item.setUserId(userId);
        item.setAwardId(awardId);
        item.setActionTypes(awards);
        item.setPoints(total);
        item.setOccurredAt(newReport.getEpochTimestamp());
        item.setCreatedAt(clock.instant());
        try {
            history.putIfAbsent(item);
            return true;
        } catch (ConditionalCheckFailedException e) {
            return false;
        }
    }
```

Expected: a warning about the decision of `FridgeInfoQueries`, which would return notes without a report. The two classes never call
each other, only the data connects them. Click **Fix the code**, put `item.setNewReport(newReport);` back and save. The warning disappears.

## 5. A larger piece of new code

The history is written before the stats. If the second write fails, the repeated event counts as a duplicate and the stats never catch up.
Add this method to `consumer/RewardsWriter.java` before the last `}`, with `import rewards.model.HistoryKey;` and
`import rewards.model.HistoryPage;` at the top, and save. It deletes, reads page by page and writes:

```java
    /** Counts everything again from the history. */
    public void rebuildUserActionStats(String userId) {
        stats.delete(userId);
        HistoryKey startKey = null;
        do {
            HistoryPage page = history.query(userId, startKey);
            for (UserPointsHistoryItem item : page.getItems()) {
                updateUserActionStats(userId, item.getActionTypes());
            }
            startKey = page.getLastEvaluatedKey();
        } while (startKey != null);
    }
```

Expected: no warning, and questions about the new logic, for example why the stats are deleted first.

## 6. More places to change

Record a decision about the part first, then make the change.

| File | Change | Worth watching |
| --- | --- | --- |
| `notes/ReportNotesApi.java` | `MAX_LIMIT` to 1000 | only a number outside the method changes |
| `notes/ReportNotesApi.java` | use 100 instead of answering 400 when the limit is too high | an error becomes a silent correction |
| `consumer/RewardsConsumer.java` | leave the timestamp out of `awardId` | one award per fridge and user, forever |
| `consumer/RewardsConsumer.java` | update the stats before the history | the order of two writes |
| `consumer/RewardsWriter.java` | remove the loop over `ActionType.values()` | counters no longer start at 0 |
| `cleanup/UserDeletionCleanup.java` | remove `stats.delete(userId)` | a deleted user keeps a total |
| `cleanup/UserDeletionCleanup.java` | query only the first page | old rows stay |
| `cleanup/UserDeletionCleanup.java` | try the keys that `batchDelete` returns again | the original ignores them |

## Start over

Close the window, delete `decisions.json` and `devrecall-analyses.json` in this folder, and undo your changes under `src`.
