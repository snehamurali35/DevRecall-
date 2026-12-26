# Full workflow demo

A practice where customers cancel appointments. `CancellationDesk` starts without its `cancel` method, and you write it in step 1.
`ReminderJob` reads the `cancelled` flag that `cancel` sets, so a change in one file can break a decision made in the other.

Start it with the launch configuration **Run Extension (full workflow demo)**. The three DevRecall settings are already on in this folder.
Open **View > Problems** in the new window. The Debug Console of the first window shows the questions, the generated code and its results.
After each save wait for a message at the bottom right before you go on. With qwen2.5-coder:14b that takes from one to several minutes.
The words of the questions differ from run to run, and so may the number of questions.

## 1. New code: discovery asks

Add this method to `CancellationDesk.java` before the last `}` and save:

```java
    public void cancel(Appointment appointment) {
        if (appointment.isCancelled()) {
            return;
        }
        appointment.setCancelled(true);
        appointments.save(appointment);
        if (appointment.getHoursUntilStart() >= FREE_HOURS) {
            payments.refund(appointment);
        }
    }
```

Click **Review Questions** when "DevRecall found ... new engineering question(s)" appears. VS Code hides that message after a while; the
entry **DevRecall: ... questions** in the status bar at the bottom left opens the same questions and stays until they are answered. Select the answer that fits these rules: a cancelled
appointment is not handled again, and money goes back only 24 hours or more ahead. Then open `decisions.json`: each answer is an entry with
`requirement`, `evidence` and the status `accepted`.

## 2. A second file

Open `ReminderJob.java`, type a space at the end of a line and save. Select the answer that says cancelled appointments get no reminder.

## 3. A harmless rewrite: verification stays quiet

Replace `cancel` and save. It is written differently and does the same:

```java
    public void cancel(Appointment appointment) {
        if (!appointment.isCancelled()) {
            appointment.setCancelled(true);
            appointments.save(appointment);
            if (appointment.getHoursUntilStart() >= FREE_HOURS) {
                payments.refund(appointment);
            }
        }
    }
```

Expected: no entry in Problems. Discovery may still ask about a part of the logic that has no decision yet.

## 4. A change that breaks a decision in another file

Replace `cancel` and save. The line with `setCancelled(true)` is gone:

```java
    public void cancel(Appointment appointment) {
        if (appointment.isCancelled()) {
            return;
        }
        appointments.save(appointment);
        if (appointment.getHoursUntilStart() >= FREE_HOURS) {
            payments.refund(appointment);
        }
    }
```

Expected: a warning, a squiggle on `cancel` and entries in Problems. One of them is about the decision of `ReminderJob`, provided step 2 saved one.
Try **Review Evidence**, then **Fix the code**: it shows the method and adds the date of the confirmation to the `evidence` of the decision.
The entries in Problems stay, because the code still breaks the rules. Other questions about the changed method wait until then.

## 5. Change it back

Paste the method of step 1 again and save. Expected: the entries in Problems disappear, and what you decided in step 1 is not asked again.

## 6. A new intent replaces an old one

Every cancellation is refunded from now on. Replace `cancel` and save:

```java
    public void cancel(Appointment appointment) {
        if (appointment.isCancelled()) {
            return;
        }
        appointment.setCancelled(true);
        appointments.save(appointment);
        payments.refund(appointment);
    }
```

Expected: a warning about the 24 hours. Click **Change the decision**. The review tab then shows two or three new intents; choose one. In `decisions.json`
the old entry is now `superseded` and the new one `accepted`, and the entry in Problems disappears. **None of these** saves nothing and leaves the
warning open. If the message is gone, use the light bulb on the underlined line.

To see the new decision at work, paste the method of step 1 once more and save: the warning is now about the new decision.

## Start over

Close the window, delete `decisions.json` and `devrecall-analyses.json` in this folder, and remove the `cancel` method.
