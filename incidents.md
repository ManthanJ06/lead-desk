# Incident Report

## 1. Late-night leads missing from daily summary
**How I found it:** I checked the daily digest logic and noticed that leads submitted late at night were not included in the next morning's summary
**Cause:** The date boundaries were not being handled correctly for Indian Standard Time (IST)
**Fix:** Updated the start and end dates to use explicit IST offsets. Added a test for a late-night lead

## 2. Leads Today counter showing zero
**How I found it:** I checked how the dashboard was calculating today's lead count
**Cause:** The count was stored in a variable in memory. When the server restarted or another server instance handled the request, the count could be lost
**Fix:** Changed the counter to calculate the total directly from the database using today's IST date range. Added a test for the count

## 3. Slow leads list
**How I found it:** I reviewed the leads API and found that it was making extra database queries for every lead
**Cause:** It was using separate queries to get owner names and note counts,, This is known as the N+1 query problem
**Fix:** Used a SQL JOIN and a subquery to fetch the required data in one query

## 4. Sales manager could see Accounts leads
**How I found it:** I checked the access-control logic and tested what leads a sales manager could access
**Cause:** The manager role was allowed to see all leads instead of only leads belonging to their team
**Fix:** Updated the access-control logic so managers can only see leads from their own team. Admins can still see all leads

## 5. Notes appearing empty
**How I found it:** I checked the notes migration and found that existing note content was not being copied
**Cause:** The migration checked whether the new content column was not NULL, even though it was NULL for existing records
**Fix:** Added a new migration, `004_notes_content_backfill.sql`, to copy the old body values into the content column

## 6. Duplicate leads and thank-you emails

**How I found it:** I tested the enquiry form with the same submission sent twice and found that duplicate records and emails could be created
**Cause:** The API did not properly prevent repeated submissions
**Fix:** Added a unique index on `submission_id` and updated the API to ignore duplicate inserts. It now returns the existing lead for repeated submissions and sends the thank-you email only for new leads

# Testing
Added tests for the fixes and ran:
```bash
node --test --test-reporter=spec ./test/leads.test.js
``
**Result: All 10 tests passed.**