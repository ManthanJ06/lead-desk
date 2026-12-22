import express from "express";
import { createMailer } from "./lib/mailer.js";
import { leadScope } from "./lib/access.js";
import { runDigest } from "./lib/digest.js";

const TEAMS = ["sales", "accounts"];
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export function createApp({
  db,
  mailer = createMailer(db),
  clock = () => new Date(),
} = {}) {
  const app = express();
  app.use(express.json());

  function currentUser(req) {
    const id = Number(req.get("x-user-id"));
    if (!id) return null;
    return db.prepare("SELECT * FROM users WHERE id = ?").get(id) ?? null;
  }

  function requireUser(req, res, next) {
    const user = currentUser(req);
    if (!user) return res.status(401).json({ error: "Not signed in" });
    req.user = user;
    next();
  }

  // Health check
  app.get("/api/health", (req, res) => res.json({ ok: true }));

  // Get users
  app.get("/api/users", (req, res) => {
    res.json(
      db.prepare("SELECT id, name, role, team FROM users ORDER BY id").all(),
    );
  });

  // POST: Create a lead and prevent duplicate submissions.
  app.post("/api/leads", async (req, res) => {
    const { name, email, phone, message, team, submission_id } = req.body ?? {};

    if (!name?.trim() || !email?.includes("@") || !message?.trim()) {
      return res.status(400).json({
        error: "Name, a valid email and a message are required",
      });
    }

    const leadTeam = TEAMS.includes(team) ? team : "sales";

    const submissionId =
      typeof submission_id === "string" && submission_id.trim()
        ? submission_id.trim()
        : null;

    try {
      const result = db
        .prepare(
          `
          INSERT INTO leads
            (name, email, phone, message, team, submission_id)
          VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT DO NOTHING
        `,
        )
        .run(
          name.trim(),
          email.trim(),
          phone ?? null,
          message.trim(),
          leadTeam,
          submissionId,
        );

      // Duplicate: return existing lead without sending another email.
      if (result.changes === 0) {
        const existingLead = db
          .prepare("SELECT id FROM leads WHERE submission_id = ?")
          .get(submissionId);

        if (!existingLead) {
          return res.status(409).json({
            error: "Submission could not be processed",
          });
        }

        return res.status(200).json({
          id: Number(existingLead.id),
          duplicate: true,
        });
      }

      // Send thank-you email only for a newly created lead.
      await mailer.send({
        to: email.trim(),
        subject: "Thanks for your enquiry",
        body: `Hi ${name.trim()}, thanks for getting in touch. Our ${leadTeam} team will reply shortly.`,
      });

      return res.status(201).json({
        id: Number(result.lastInsertRowid),
        duplicate: false,
      });
    } catch (err) {
      console.error("Failed to process enquiry:", err);

      return res.status(500).json({
        error: "Unable to process your enquiry",
      });
    }
  });

  // GET: Today's lead count, calculated using IST boundaries.
  app.get("/api/stats", (req, res) => {
    const now = clock();

    const today = new Date(now.getTime() + IST_OFFSET_MS)
      .toISOString()
      .slice(0, 10);

    const start = new Date(`${today}T00:00:00+05:30`);
    const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);

    const result = db
      .prepare(
        `
        SELECT COUNT(*) AS leadsToday
        FROM leads
        WHERE created_at >= ? AND created_at < ?
      `,
      )
      .get(start.toISOString(), end.toISOString());

    res.json({ leadsToday: result.leadsToday });
  });

  // GET: List leads with owner names and notes counts.
  app.get("/api/leads", requireUser, (req, res) => {
    const scope = leadScope(req.user);

    const leads = db
      .prepare(
        `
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
        WHERE ${scope.where}
        ORDER BY leads.created_at DESC
      `,
      )
      .all(...scope.params);

    res.json(leads);
  });

  // GET: One lead with its notes.
  app.get("/api/leads/:id", requireUser, (req, res) => {
    const lead = db
      .prepare("SELECT * FROM leads WHERE id = ?")
      .get(Number(req.params.id));

    if (!lead) {
      return res.status(404).json({ error: "Lead not found" });
    }

    const notes = db
      .prepare(
        `
        SELECT notes.id, notes.content AS text, notes.created_at,
               users.name AS author
        FROM notes
        JOIN users ON users.id = notes.author_id
        WHERE notes.lead_id = ?
        ORDER BY notes.created_at
      `,
      )
      .all(lead.id);

    res.json({ ...lead, notes });
  });

  // POST: Add a note to a lead.
  app.post("/api/leads/:id/notes", requireUser, (req, res) => {
    const text = req.body?.text?.trim();

    if (!text) {
      return res.status(400).json({ error: "Note text is required" });
    }

    const lead = db
      .prepare("SELECT id FROM leads WHERE id = ?")
      .get(Number(req.params.id));

    if (!lead) {
      return res.status(404).json({ error: "Lead not found" });
    }

    const result = db
      .prepare(
        `
        INSERT INTO notes (lead_id, author_id, body, content)
        VALUES (?, ?, ?, ?)
      `,
      )
      .run(lead.id, req.user.id, text, text);

    res.status(201).json({ id: Number(result.lastInsertRowid) });
  });

  // POST: Daily digest, called by the scheduler.
  app.post("/api/internal/digest", async (req, res) => {
    res.json(await runDigest(db, mailer, clock()));
  });

  return app;
}
