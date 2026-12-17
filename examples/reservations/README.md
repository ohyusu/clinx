# Dayroom · Try a reservation with a colleague

[简体中文](README.zh-CN.md)

Use Node.js 24.20 or newer. This directory contains the complete local app. It has no package dependencies and does not require Clinx. Keep the data and links on one machine. All times are UTC.

```sh
node server.mjs
```

The terminal prints new links for **Robin** and **Sage**. Use two separate windows in the same machine's browser, ideally one private. Open each link exactly as printed. A member name and two credits appear at the top on a fresh database. The page removes the private fragment from the address bar. Use the original terminal link to open a new tab. Never forward it.

## Five-minute walkthrough

| Action                                                                                                        | What to look for                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Robin selects Cedar, tomorrow at 11:30 UTC, 30 minutes. Press **Reserve room**, then reload.                  | The same reservation remains and Robin has one credit. On a narrow window, scroll below the form. Use Tab and Enter for keyboard operation.                                                                       |
| Sage selects Cedar for 11:45 on the same date.                                                                | The app reports a conflict. Choose **Use available time**, check the new start of 12:00 and confirm. Only Sage’s booking offers Sage a **Cancel** button.                                                         |
| Robin cancels the 11:30 booking.                                                                              | A pending reservation still blocks the room. A worker completes the cancellation and returns the credit. Wait for two credits before reusing the slot. Completion may be fast enough to skip the pending display. |
| In Sage’s window, choose **Refresh**. Robin books the original time again.                                    | Both reservations fit. The end of one slot may equal the beginning of the next.                                                                                                                                   |
| Stop the server with Ctrl+C. In the same directory start it again, open both new links and reselect the date. | The confirmed bookings and balances persist. Old links expire when the server stops.                                                                                                                              |

## Interrupted connection

Keep the original tab open. If a reply is lost, use **Check original request**. A reconnect, reload or return to the tab also reads the schedule. A confirmed operation needs no resend. If the server has no matching change, choose **Send saved request** only if you still want it. The page checks again, then can send the original request ID and input. You cannot submit a new booking while resolving an earlier request. A pending cancellation keeps its credit reserved. If the worker stopped, restart the server using the same data directory.

Drafts and unresolved requests belong to that tab and identity. Closing the tab or changing the server origin can lose the local draft. The server may already have committed the change. Reopen the correct member link and inspect the date and balance before trying again.

## Data and limits

By default the server stores bookings, a credit ledger and a durable message queue in `.rooms/rooms.sqlite` under its working directory. To start an independent exercise, choose a fresh private directory before starting the server. On macOS or Linux, run `ROOM_DATA="$(mktemp -d)" && export ROOM_DATA && echo "$ROOM_DATA" && node server.mjs` and record the directory separately if you want to use it again. For a repeatable data path, set `ROOM_DATA` to an absolute directory you control. After stopping both processes, remove only the disposable data directory you created.

One booking consumes one of two credits. The UI offers 30, 60 or 90 minutes. The API allows at most four hours. Only a completed cancellation restores a credit. This local exercise uses two synthetic members, three rooms and loopback HTTP. It has no invitations, administrators, public hosting or automatic time-based expiry. The separate acceptance runner can simulate an expiry event in an isolated database. A resized browser window does not test a physical phone.
