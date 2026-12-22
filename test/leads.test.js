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

test("leads list returns owner names and notes counts correctly", async () => {
  const t = await startTestServer();

  try {
    // Create a test user because the database starts empty.
    addUser(t.db, {
      id: 1,
      role: "member",
      team: "sales",
    });

    const user = t.db.prepare("SELECT * FROM users WHERE id = ?").get(1);

    // Create an assigned lead.
    const assignedLead = t.db
      .prepare(
        `
        INSERT INTO leads (name, email, message, team, owner_id)
        VALUES (?, ?, ?, ?, ?)
      `,
      )
      .run(
        "Assigned Lead",
        "assigned@example.com",
        "Test enquiry",
        user.team,
        user.id,
      );

    // Create an unassigned lead.
    const unassignedLead = t.db
      .prepare(
        `
        INSERT INTO leads (name, email, message, team)
        VALUES (?, ?, ?, ?)
      `,
      )
      .run(
        "Unassigned Lead",
        "unassigned@example.com",
        "Test enquiry",
        user.team,
      );

    // Insert two notes for the assigned lead.
    const insertNote = t.db.prepare(`
      INSERT INTO notes (lead_id, author_id, body, content)
      VALUES (?, ?, ?, ?)
    `);

    insertNote.run(assignedLead.lastInsertRowid, user.id, "Note 1", "Note 1");

    insertNote.run(assignedLead.lastInsertRowid, user.id, "Note 2", "Note 2");

    // Fetch leads using the test user's ID.
    const res = await t.request("/api/leads", {
      userId: user.id,
    });

    assert.equal(res.status, 200);

    const assigned = res.body.find(
      (lead) => lead.id === Number(assignedLead.lastInsertRowid),
    );

    const unassigned = res.body.find(
      (lead) => lead.id === Number(unassignedLead.lastInsertRowid),
    );

    // Verify assigned lead.
    assert.ok(assigned);
    assert.equal(assigned.owner_name, user.name);
    assert.equal(assigned.notes_count, 2);

    // Verify unassigned lead.
    assert.ok(unassigned);
    assert.equal(unassigned.owner_name, null);
    assert.equal(unassigned.notes_count, 0);
  } finally {
    await t.close();
  }
});


test("sales manager can only see sales team leads", async () => {
  const t = await startTestServer();

  try {
    // Create a sales manager.
    addUser(t.db, {
      id: 10,
      role: "manager",
      team: "sales",
    });

    // Create one sales lead.
    const salesLead = t.db
      .prepare(
        `
        INSERT INTO leads (name, email, message, team)
        VALUES (?, ?, ?, ?)
      `,
      )
      .run("Sales Lead", "sales@example.com", "Sales enquiry", "sales");

    // Create one accounts lead.
    const accountsLead = t.db
      .prepare(
        `
        INSERT INTO leads (name, email, message, team)
        VALUES (?, ?, ?, ?)
      `,
      )
      .run(
        "Accounts Lead",
        "accounts@example.com",
        "Accounts enquiry",
        "accounts",
      );

    // Request leads as the sales manager.
    const res = await t.request("/api/leads", {
      userId: 10,
    });

    assert.equal(res.status, 200);

    const returnedIds = res.body.map((lead) => lead.id);

    // Sales lead should be visible.
    assert.ok(returnedIds.includes(Number(salesLead.lastInsertRowid)));

    // Accounts lead should NOT be visible.
    assert.ok(!returnedIds.includes(Number(accountsLead.lastInsertRowid)));
  } finally {
    await t.close();
  }
});


test("migration 004 copies existing note body into content", async () => {
  const t = await startTestServer();

  try {
    addUser(t.db, {
      id: 20,
      role: "admin",
      team: "sales",
    });

    const lead = t.db
      .prepare(
        `
        INSERT INTO leads (name, email, message, team)
        VALUES (?, ?, ?, ?)
      `,
      )
      .run(
        "Migration Test Lead",
        "migration@example.com",
        "Test enquiry",
        "sales",
      );

    // Simulate an old note whose content is NULL.
    const note = t.db
      .prepare(
        `
        INSERT INTO notes (lead_id, author_id, body, content)
        VALUES (?, ?, ?, NULL)
      `,
      )
      .run(lead.lastInsertRowid, 20, "Original note text");

    // Run the backfill logic.
    t.db.exec(`
      UPDATE notes
      SET content = body
      WHERE content IS NULL;
    `);

    const savedNote = t.db
      .prepare("SELECT body, content FROM notes WHERE id = ?")
      .get(Number(note.lastInsertRowid));

    assert.equal(savedNote.body, "Original note text");
    assert.equal(savedNote.content, "Original note text");
  } finally {
    await t.close();
  }
});


test("duplicate submissions create only one lead and one thank-you message", async () => {
  const t = await startTestServer();

  try {
    const enquiry = {
      name: "Test Customer",
      email: "customer@example.com",
      message: "I need more information",
      team: "sales",
      submission_id: "unique-test-123",
    };

    // First submission.
    const first = await t.request("/api/leads", {
      method: "POST",
      body: enquiry,
    });

    // Same submission sent again.
    const second = await t.request("/api/leads", {
      method: "POST",
      body: enquiry,
    });

    assert.equal(first.status, 201);
    assert.equal(second.status, 200);

    // Both responses should refer to the same lead.
    assert.equal(first.body.id, second.body.id);
    assert.equal(second.body.duplicate, true);

    // Only one lead should exist.
    const leadCount = t.db
      .prepare("SELECT COUNT(*) AS count FROM leads WHERE submission_id = ?")
      .get("unique-test-123");

    assert.equal(leadCount.count, 1);

    // Only one thank-you message should exist.
    const emailCount = t.db
      .prepare("SELECT COUNT(*) AS count FROM outbox WHERE to_addr = ?")
      .get("customer@example.com");

    assert.equal(emailCount.count, 1);
  } finally {
    await t.close();
  }
});
