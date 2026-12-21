# Taskbook

A single-user notebook for Google Apps Script. Capture tasks, notes and meetings, pin ideas, organize checklists with tags, and track time. Timed tasks can sync to Google Calendar. Reminder emails work independently of calendar events.

## Install

1. Create a standalone Apps Script project. Copy Code.gs and create an HTML file named Index with the contents of Index.html. Enable the manifest in Project Settings and copy appsscript.json.
2. Deploy as a web app that executes as you. Set access to **Only myself**. Authorize the requested permissions and copy the deployment URL ending in /exec.
3. In Project Settings → Script Properties, set `PRIVATE_APP_URL` to that exact URL and `REMINDER_EMAIL` to your own address. The UI stays locked until the URL matches. Run `checkReminderAccess` in the editor to authorize reminders.
4. Open the private URL. Add a task without a time to check capture before connecting your calendar. Configure calendar routing from the gear menu.

## Optional iPhone arrival automation

Create a separate web app deployment from this same project with access set to Anyone, executing as you. Keep the original deployment owner-only. Register the second /exec URL in Calendar settings. Use the phone icon to build and test the shortcut before enabling Arrive. Attendance defaults to UTC and Sunday through Thursday. The illustrated backgrounds follow the device clock.

## Privacy

Keep the script project private. Script Properties contain the notebook, attendance, configuration and generated access keys. Calendar events and email leave the notebook when enabled. Treat every generated shortcut URL as a password. The live link can mark attendance, and the task feed key can read task data and control the work clock. Never commit settings, exported data or private links. Disable the optional deployment if you no longer need it.
