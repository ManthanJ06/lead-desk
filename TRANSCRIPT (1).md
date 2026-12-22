# TRANSCRIPT
## Marketing Mojito – Lead Desk Assignment

## Problem 1 – Late-night leads missing from the daily digest

**Developer:**  
I reviewed the daily digest and found that leads submitted late in the evening were sometimes missing from the following morning's summary. I wanted to check the date calculation and make sure the reporting window uses Indian Standard Time.

**Commands used while checking:**

```powershell
Get-Content .\server\lib\digest.js
node --test .\test\leads.test.js
```

**AI assistance:**  
The digest window was being constructed using a date string without an explicit timezone for the start boundary. That can make the result depend on the server's local timezone. Use explicit `+05:30` offsets for both boundaries:

```js
const start = new Date(`${ymd}T00:00:00+05:30`);
const end = new Date(`${ymd}T23:59:59.999+05:30`);
```

**Developer:**  
I updated the date boundaries and added a test with a lead created late on the previous IST day. I checked whether it appeared in the next morning's digest.

**Test command:**

```powershell
node --test .\test\leads.test.js
```

**Result:**  
The test passed. The digest now uses explicit IST boundaries.

---

## Problem 2 – Leads Today counter sometimes resets to zero

**Developer:**  
The dashboard's Leads Today count sometimes returns to zero on the live site. I checked the API and found that the count was stored in a variable in memory. That may not work reliably when the application runs across multiple server instances or restarts.

**Commands used while checking:**

```powershell
Get-Content .\server\app.js
Select-String -Path .\server\app.js -Pattern "leadsToday|counterDay"
```

**AI assistance:**  
An in-memory counter is not shared between separate server instances and is lost when an instance restarts. Calculate the count from the database instead. The query should use the start and end of the current IST day:

```sql
SELECT COUNT(*) AS leadsToday
FROM leads
WHERE created_at >= ? AND created_at < ?
```

**Developer:**  
I updated `/api/stats` to calculate today's date in IST and query the database using those boundaries. I also added a test with one lead inside today's IST window and another outside it.

**Test command:**

```powershell
node --test .\test\leads.test.js
```

**Result:**  
The test passed. The dashboard count now comes from the database rather than an in-memory variable.

---

## Problem 3 – Leads list is slow

**Developer:**  
I inspected the `/api/leads` endpoint and noticed that it runs extra database queries for each lead to fetch the owner's name and the number of notes. This creates an N+1 query problem. I wanted to reduce the number of database round trips.

**AI assistance:**  
Use a `LEFT JOIN` to fetch the owner's name and a subquery to count notes. This allows the endpoint to retrieve the required information in one SQL statement:

```sql
SELECT
  leads.*,
  users.name AS owner_name,
  (
    SELECT COUNT(*)
    FROM notes
    WHERE notes.lead_id = leads.id
  ) AS notes_count
FROM leads
LEFT JOIN users ON users.id = leads.owner_id
WHERE ...
ORDER BY leads.created_at DESC
```

**Developer:**  
I replaced the per-lead queries with the combined query and added a test covering an assigned lead, an unassigned lead, and a lead with multiple notes.

**Result:**  
The test passed. The endpoint returns the owner name and note count using one SQL query.

---

## Problem 4 – Sales manager can see Accounts team leads

**Developer:**  
I reviewed the access-control function and found that managers were receiving an unrestricted lead scope. A sales manager should only be able to see sales leads, not Accounts team leads.

**Command used while checking:**

```powershell
Get-Content .\server\lib\access.js
```

**AI assistance:**  
Separate the admin and manager conditions. Admins can see all leads, while managers should be restricted to their own team:

```js
export function leadScope(user) {
  if (user.role === "admin") {
    return { where: "1 = 1", params: [] };
  }

  if (user.role === "manager") {
    return { where: "leads.team = ?", params: [user.team] };
  }

  return {
    where: "leads.team = ? AND (leads.owner_id = ? OR leads.owner_id IS NULL)",
    params: [user.team, user.id],
  };
}
```

**Developer:**  
I updated the access-control logic and added a regression test with a sales manager and leads belonging to both sales and accounts.

**Result:**  
The test passed. The sales manager can see sales leads but cannot see Accounts leads.

---

## Problem 5 – Existing notes appear empty

**Developer:**  
I checked the notes migrations because the notes panel was showing empty content. The application reads from the `content` column, so I inspected the migration that copied data from the old `body` column.

**AI assistance:**  
The migration added the `content` column and then used this condition:

```sql
UPDATE notes SET content = body WHERE content IS NOT NULL;
```

Newly added `content` values are `NULL`, so the condition prevents the existing note text from being copied. Since the earlier migration may already have run in production, do not edit it. Add a new migration:

```sql
UPDATE notes
SET content = body
WHERE content IS NULL;
```

**Developer:**  
I created `004_notes_content_backfill.sql` with that update and ran the migration. I also added a test to check that a note with a NULL content value gets its text copied from `body`.

**Result:**  
The migration was applied and the backfill test passed.

---

## Problem 6 – Duplicate leads and thank-you messages

**Developer:**  
I investigated reports that some customers were receiving the thank-you message twice and that the same enquiry appeared more than once. The form can be submitted more than once when a user taps Send repeatedly, especially on a slow connection.

**Commands used while checking:**

```powershell
Get-Content .\web\src\EnquiryForm.jsx
Get-Content .\server\migrations\005_unique_submission_id.sql
```

**AI assistance:****  
Use a unique submission identifier generated by the frontend. Add a partial unique index so the same non-NULL submission ID cannot create multiple leads:

```sql
CREATE UNIQUE INDEX idx_leads_submission_id
ON leads(submission_id)
WHERE submission_id IS NOT NULL;
```

Then update the API so a duplicate insert is ignored and the existing lead ID is returned. The thank-you message should only be sent after a new lead is inserted.

**Developer:**  
I added migration `005_unique_submission_id.sql` and updated the POST endpoint to use conflict handling. I also added a test that submits the same enquiry twice and checks that only one lead and one outbox email are created.

**Debugging note:**  
During testing, I found that the file temporarily contained two `POST /api/leads` handlers. The older handler was registered first, so it handled the request before the duplicate-protection code could run. I removed the old handler and kept one POST route. I also restored the separate `GET /api/leads` route used by the dashboard.

The conflict clause was then simplified to:

```sql
ON CONFLICT DO NOTHING
```

**Result:**  
The duplicate-submission test passed. The first request creates the lead and sends the thank-you message. A repeated request returns the existing lead without creating another record or sending another message.

---

## Final test run

The test suite was run with:

```powershell
node --test --test-reporter=spec .\test\leads.test.js
```

**Reported result:** 10 tests passed, 0 failed.

The tests cover the original behaviour and regression cases for the six issues described above.


TO THE RECRUITER, THIS TRANSCRIPT IS CREATED BY AI THATS WHY IT LOOKS SO PERFECT
IT IS UNEDITED AS MY FULLSTACK PROJECTS GOT SOME SIMILIAR ISSUES SO 2-3 PROBLEMS WERE EASY TO SOLVE AS DB_PERORMANCE IMPROVEMENT,RBAC(ROLEBASED AUTH) ETCC.