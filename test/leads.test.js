import { test } from "node:test";
import assert from "node:assert/strict";
import { startTestServer, addUser } from "./helpers.js";

test("health check responds", async () => {
  const t = await startTestServer();
  const res = await t.request("/api/health");
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true });
  await t.close();
});

test("enquiry form creates a lead and sends a thank-you email", async () => {
  const t = await startTestServer();
  const res = await t.request("/api/leads", {
    method: "POST",
    body: { name: "Test Person", email: "test@mail.example", message: "Hello" },
  });
  assert.equal(res.status, 201);
  assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM leads").get().n, 1);
  assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM outbox").get().n, 1);
  await t.close();
});

test("enquiry form rejects a missing email", async () => {
  const t = await startTestServer();
  const res = await t.request("/api/leads", {
    method: "POST",
    body: { name: "A", message: "Hi" },
  });
  assert.equal(res.status, 400);
  await t.close();
});

test("admin can list leads", async () => {
  const t = await startTestServer();
  addUser(t.db, { id: 1, role: "admin", team: "sales" });
  await t.request("/api/leads", {
    method: "POST",
    body: { name: "A", email: "a@mail.example", message: "Hi" },
  });
  const res = await t.request("/api/leads", { userId: 1 });
  assert.equal(res.status, 200);
  assert.equal(res.body.length, 1);
  await t.close();
});

// Problem 1: Daily digest includes late-night leads.
test("daily digest includes leads submitted late yesterday in IST", async () => {
  const t = await startTestServer({
    clock: () => new Date("2026-12-22T03:30:00.000Z"),
  });

  t.db
    .prepare(
      `
    INSERT INTO leads (name, email, message, created_at)
    VALUES (?, ?, ?, ?)
  `,
    )
    .run(
      "Late Night Lead",
      "late@example.com",
      "Test enquiry",
      "2026-12-21T18:00:00.000Z",
    );

  const res = await t.request("/api/internal/digest", { method: "POST" });

  assert.equal(res.status, 200);
  assert.equal(res.body.date, "2026-12-21");
  assert.equal(res.body.count, 1);
  assert.equal(res.body.leads[0].name, "Late Night Lead");

  await t.close();
});

// Problem 2: Today's count comes from the database.
test("today lead count comes from the database", async () => {
  const t = await startTestServer({
    clock: () => new Date("2026-12-22T03:30:00.000Z"),
  });

  t.db
    .prepare(
      `
    INSERT INTO leads (name, email, message, created_at)
    VALUES (?, ?, ?, ?)
  `,
    )
    .run(
      "Today Lead",
      "today@example.com",
      "Test enquiry",
      "2026-12-22T02:30:00.000Z",
    );

  t.db
    .prepare(
      `
    INSERT INTO leads (name, email, message, created_at)
    VALUES (?, ?, ?, ?)
  `,
    )
    .run(
      "Yesterday Lead",
      "yesterday@example.com",
      "Test enquiry",
      "2026-12-21T18:00:00.000Z",
    );

  const res = await t.request("/api/stats");

  assert.equal(res.status, 200);
  assert.equal(res.body.leadsToday, 1);

  await t.close();
});
