// Homeland Group — REST API (Node.js + Express + MySQL via ./db.js)
// No Python/FastAPI. Runs as a single Node process that serves the built
// React frontend and the /api routes (Hostinger managed Node.js or VPS).
try { require("dotenv").config({ path: require("path").join(__dirname, ".env") }); } catch (e) { /* dotenv optional (host dashboard env) */ }
const express = require("express");
const cors = require("cors");
const multer = require("multer");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const seed = require("./seed-data.json");
const { sendEmail } = require("./email");
const mysqlDb = require("./db");
const sync = require("./sync");
const integrations = require("./integrations");

// Build an absolute, public HTTPS URL for an asset path. Meta requires public
// image URLs; PUBLIC_SITE_URL should be the live domain on Hostinger.
const PUBLIC_SITE_URL = (process.env.PUBLIC_SITE_URL || process.env.SITE_URL || "").replace(/\/$/, "");
function absoluteUrl(p) {
  if (!p) return "";
  if (/^https?:\/\//i.test(p)) return p;
  if (!PUBLIC_SITE_URL) return p; // can't absolutise yet
  return `${PUBLIC_SITE_URL}${p.startsWith("/") ? "" : "/"}${p}`;
}

// ---- Build / version marker (lets the owner confirm the live site is the real
// Homeland backend and that it is running the latest code, not a placeholder). ----
const BUILD = (() => {
  let version = "1.0.0";
  try { version = require("../package.json").version || version; } catch (e) { /* optional */ }
  return {
    service: "homeland-api",
    version,
    build: process.env.BUILD_TAG || "homeland-live-2026-11-21",
    commit: process.env.BUILD_SHA || process.env.SOURCE_COMMIT || process.env.GIT_COMMIT || null,
    node: process.version,
    started_at: new Date().toISOString(),
  };
})();

const JWT_SECRET = process.env.JWT_SECRET || "change-me";
const JWT_EXPIRE_MINUTES = parseInt(process.env.JWT_EXPIRE_MINUTES || "1440", 10);
// Admin login via env (preferred). ADMIN_EMAIL kept as a fallback username.
const ADMIN_USERNAME = process.env.ADMIN_USERNAME || process.env.ADMIN_EMAIL || "admin";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "Homeland@2013";
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || "admin@homelandgroup.org";
const ALLOWED_EXT = [".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif", ".pdf"];
const EMERGENT_LLM_KEY = process.env.EMERGENT_LLM_KEY || "";
const LLM_PROXY = (process.env.INTEGRATION_PROXY_URL || "https://integrations.emergentagent.com") + "/llm/chat/completions";

// Call the Emergent LLM gateway (OpenAI-compatible). provider: openai|anthropic|gemini.
async function callLLM(messages, { provider = "openai", model = "gpt-5.4", temperature } = {}) {
  if (!EMERGENT_LLM_KEY) throw new Error("LLM key not configured");
  const resolvedModel = provider === "gemini" ? `gemini/${model}` : model;
  const body = { model: resolvedModel, messages };
  if (temperature != null) body.temperature = temperature;
  const r = await fetch(LLM_PROXY, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${EMERGENT_LLM_KEY}` },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    const txt = await r.text().catch(() => "");
    throw new Error(`LLM gateway ${r.status}: ${txt.slice(0, 200)}`);
  }
  const data = await r.json();
  return data?.choices?.[0]?.message?.content || "";
}

// ---- AI auto-SEO engine ----------------------------------------------------
// Generates optimised SEO metadata + a social caption for a piece of content
// (blog post, project, update) using the Emergent Universal Key. Returns a
// normalised object and never throws into the caller (safe to await on save).
function parseJsonLoose(txt) {
  if (!txt) return null;
  let s = String(txt).trim().replace(/^```(?:json)?/i, "").replace(/```$/,"").trim();
  const a = s.indexOf("{"), b = s.lastIndexOf("}");
  if (a !== -1 && b !== -1) s = s.slice(a, b + 1);
  try { return JSON.parse(s); } catch { return null; }
}

async function generateSeo({ kind = "blog post", title = "", body = "", extra = "" }) {
  if (!EMERGENT_LLM_KEY) throw new Error("AI is not configured");
  const brand = "Homeland Group, a premium real-estate developer in Mohali / Chandigarh tri-city, India";
  const sys = `You are an expert real-estate SEO copywriter for ${brand}. ` +
    `Write accurate, non-spammy SEO metadata. Never invent prices, RERA numbers or facts not present in the input. ` +
    `Return ONLY a JSON object with keys: meta_title (<=60 chars, compelling), meta_description (140-160 chars), ` +
    `keywords (array of 6-10 lowercase phrases incl. location terms), social_caption (1-2 sentences for Instagram/Facebook with 3-5 relevant hashtags). No markdown, no commentary.`;
  const user = `Content type: ${kind}\nTitle: ${title}\n${extra ? extra + "\n" : ""}Body:\n${String(body).slice(0, 4000)}`;
  const out = await callLLM(
    [{ role: "system", content: sys }, { role: "user", content: user }],
    { provider: "openai", model: "gpt-5.4", temperature: 0.6 }
  );
  const j = parseJsonLoose(out) || {};
  const clip = (s, n) => String(s || "").replace(/\s+/g, " ").trim().slice(0, n);
  return {
    meta_title: clip(j.meta_title || title, 70),
    meta_description: clip(j.meta_description, 180),
    keywords: Array.isArray(j.keywords) ? j.keywords.map((k) => clip(k, 50)).filter(Boolean).slice(0, 12) : [],
    social_caption: clip(j.social_caption, 400),
    generated_at: nowIso(),
  };
}

// ---- Site-visit reminders (email the sales team on the morning of each visit) ----
function escapeHtml(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

// Returns today's date as YYYY-MM-DD in the configured timezone (en-CA => ISO-like).
function todayInTz(tz) {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: tz || "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

// Find visits scheduled for today and email the sales team a single digest.
// Idempotent: each visit is marked reminder_sent so it is never emailed twice.
// Pass { force: true } to re-send during testing.
async function runVisitReminders({ force = false } = {}) {
  const db = await getDb();
  const tz = process.env.REMINDER_TZ || "Asia/Kolkata";
  const today = todayInTz(tz);
  const q = { visit_date: today };
  if (!force) q.reminder_sent = { $ne: true };
  const visits = await db.collection("site_visits").find(q, { projection: { _id: 0 } }).sort({ time_slot: 1 }).toArray();
  if (!visits.length) return { date: today, count: 0, sent: false };

  const recipient = process.env.REMINDER_EMAIL || ADMIN_EMAIL;
  const niceDate = (() => { try { return new Date(today).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" }); } catch { return today; } })();
  const rows = visits.map((v) => `
    <tr>
      <td style="padding:10px 12px;border-bottom:1px solid #eee;font-family:Arial,sans-serif;font-size:14px;color:#111">${escapeHtml(v.time_slot || "—")}</td>
      <td style="padding:10px 12px;border-bottom:1px solid #eee;font-family:Arial,sans-serif;font-size:14px;color:#111">${escapeHtml(v.name || "—")}</td>
      <td style="padding:10px 12px;border-bottom:1px solid #eee;font-family:Arial,sans-serif;font-size:14px;color:#111">${escapeHtml(v.phone || "—")}<br><span style="color:#666;font-size:12px">${escapeHtml(v.email || "")}</span></td>
      <td style="padding:10px 12px;border-bottom:1px solid #eee;font-family:Arial,sans-serif;font-size:14px;color:#111">${escapeHtml(v.project || "Any")}</td>
      <td style="padding:10px 12px;border-bottom:1px solid #eee;font-family:Arial,sans-serif;font-size:14px;color:#111">${escapeHtml(v.guests || "—")}</td>
    </tr>`).join("");
  const html = `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#faf8f3;padding:24px">
      <tr><td align="center">
        <table role="presentation" width="640" cellpadding="0" cellspacing="0" style="max-width:640px;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #eee">
          <tr><td style="background:#14110c;padding:20px 24px">
            <span style="font-family:Arial,sans-serif;font-size:18px;color:#d4af37;font-weight:bold">Homeland Group</span>
            <span style="font-family:Arial,sans-serif;font-size:13px;color:#cfc7b5;float:right">Site Visit Reminders</span>
          </td></tr>
          <tr><td style="padding:24px">
            <p style="font-family:Arial,sans-serif;font-size:16px;color:#111;margin:0 0 4px">Site visits scheduled for today</p>
            <p style="font-family:Arial,sans-serif;font-size:14px;color:#666;margin:0 0 18px">${escapeHtml(niceDate)} — <strong>${visits.length}</strong> visit(s)</p>
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #eee;border-radius:8px;overflow:hidden">
              <tr style="background:#f4f1ea">
                <th align="left" style="padding:10px 12px;font-family:Arial,sans-serif;font-size:12px;color:#555;text-transform:uppercase;letter-spacing:.5px">Time</th>
                <th align="left" style="padding:10px 12px;font-family:Arial,sans-serif;font-size:12px;color:#555;text-transform:uppercase;letter-spacing:.5px">Visitor</th>
                <th align="left" style="padding:10px 12px;font-family:Arial,sans-serif;font-size:12px;color:#555;text-transform:uppercase;letter-spacing:.5px">Contact</th>
                <th align="left" style="padding:10px 12px;font-family:Arial,sans-serif;font-size:12px;color:#555;text-transform:uppercase;letter-spacing:.5px">Project</th>
                <th align="left" style="padding:10px 12px;font-family:Arial,sans-serif;font-size:12px;color:#555;text-transform:uppercase;letter-spacing:.5px">Guests</th>
              </tr>
              ${rows}
            </table>
            <p style="font-family:Arial,sans-serif;font-size:12px;color:#999;margin:18px 0 0">Automated reminder from the Homeland Group website. We never ask for your password or card details by email.</p>
          </td></tr>
        </table>
      </td></tr>
    </table>`;
  const subject = `Today's site visits — ${visits.length} scheduled (${today})`;
  const id = await sendEmail({ to: recipient, subject, html });
  const ids = visits.map((v) => v.id);
  await db.collection("site_visits").updateMany({ id: { $in: ids } }, { $set: { reminder_sent: true, reminder_sent_at: nowIso() } });
  return { date: today, count: visits.length, sent: true, recipient, email_id: id };
}

// ---- MySQL-backed data layer (Mongo-compatible API via ./db.js) ----
const nowIso = () => new Date().toISOString();
const uuid = () => crypto.randomUUID();
const slugify = (t) =>
  (t || "").toLowerCase().replace(/[^a-z0-9\s-]/g, "").trim().replace(/[\s_-]+/g, "-");

let _seeded = false;
async function getDb() {
  let db;
  try {
    db = await mysqlDb.getDb(); // ensures connection + tables
  } catch (e) {
    console.error("[mysql] connection FAILED:", (e && e.message) || e,
      "\n[mysql] Check: (1) MYSQL_HOST/PORT/USER/PASSWORD/DATABASE are set correctly, (2) on Hostinger the app and DB share the host so MYSQL_HOST is usually 'localhost', (3) the DB user has privileges on the database.");
    throw e;
  }
  if (!_seeded) {
    _seeded = true;
    try { await ensureSeed(db); }
    catch (e) { _seeded = false; throw e; }
  }
  return db;
}

// Seed baseline content only into empty tables (admin login is env-based, no admin table needed).
async function ensureSeed(db) {
  const seedIfEmpty = async (col, docs) => {
    if ((await db.collection(col).countDocuments({})) === 0 && (docs || []).length) {
      await db.collection(col).insertMany(docs.map((d) => ({ ...d })));
    }
  };
  await seedIfEmpty("projects", seed.projects);
  await seedIfEmpty("site_content", seed.site_content);
  await seedIfEmpty("faqs", seed.faqs);
  await seedIfEmpty("team", seed.team);
  await seedIfEmpty("posts", seed.posts);
  await seedIfEmpty("updates", seed.updates);
  await seedIfEmpty("uploads", seed.uploads);
  await seedIfEmpty("build_history", seed.build_history);
}

// ---- Auth ----
function signToken(email) {
  return jwt.sign({ sub: email }, JWT_SECRET, { expiresIn: `${JWT_EXPIRE_MINUTES}m` });
}
function requireAdmin(req, res, next) {
  // Prefer the httpOnly cookie (set at login); fall back to a Bearer token so
  // API tooling / older clients keep working.
  const cookies = parseCookies(req);
  let token = cookies.admin_token || null;
  const h = req.headers.authorization || "";
  if (!token && h.startsWith("Bearer ")) token = h.slice(7);
  if (!token) return res.status(401).json({ detail: "Not authenticated" });
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    req.admin = { email: payload.sub };
    next();
  } catch (e) {
    return res.status(401).json({ detail: "Invalid or expired token" });
  }
}

// Shared cookie options for the admin session (same posture as customer auth).
const ADMIN_COOKIE_OPTS = {
  httpOnly: true,
  secure: true,
  sameSite: "none",
  path: "/",
  maxAge: JWT_EXPIRE_MINUTES * 60 * 1000,
};

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

// ---- App / Router ----
const app = express();
// CORS: if CORS_ORIGINS is set (comma-separated), allow only those origins;
// otherwise reflect the request origin (works for same-origin / single-host deploys).
const CORS_ORIGINS = (process.env.CORS_ORIGINS || "")
  .split(",").map((s) => s.trim()).filter(Boolean);
app.use(cors({
  origin: CORS_ORIGINS.length ? CORS_ORIGINS : true,
  credentials: true,
}));
app.use(express.json({ limit: "2mb" }));
const r = express.Router();

// ---- Customer auth (Emergent managed Google sign-in) ----
function parseCookies(req) {
  const h = req.headers.cookie || "";
  const o = {};
  h.split(";").forEach((p) => { const i = p.indexOf("="); if (i > -1) o[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); });
  return o;
}
async function currentUser(req) {
  const db = await getDb();
  const cookies = parseCookies(req);
  let token = cookies.session_token;
  const ah = req.headers.authorization || "";
  if (!token && ah.startsWith("Bearer ")) token = ah.slice(7);
  if (!token) return null;
  const s = await db.collection("user_sessions").findOne({ session_token: token });
  if (!s) return null;
  let exp = s.expires_at; if (typeof exp === "string") exp = new Date(exp);
  if (exp && exp.getTime() < Date.now()) return null;
  return await db.collection("users").findOne({ user_id: s.user_id }, { projection: { _id: 0 } });
}
async function requireUser(req, res, next) {
  try { const u = await currentUser(req); if (!u) return res.status(401).json({ detail: "Sign in required" }); req.user = u; next(); }
  catch (e) { res.status(500).json({ detail: "Auth error" }); }
}

const wrap = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((e) => {
  console.error(e);
  res.status(500).json({ detail: "Server error" });
});

// -------- Public --------
r.get("/", (req, res) => res.json({
  message: "Homeland Group Mohali API",
  status: "ok",
  version: BUILD.version,
  build: BUILD.build,
  commit: BUILD.commit,
  started_at: BUILD.started_at,
}));

// Build/version marker — quick way to confirm the live backend & its code revision.
r.get("/version", (req, res) => res.json(BUILD));

// Health & status readout for Hostinger / uptime monitors and the owner:
// reports DB connectivity, content counts and the running version.
// Returns 200 when MySQL is reachable, 503 otherwise. Mongo is optional.
r.get("/health", async (req, res) => {
  const out = {
    status: "ok",
    service: BUILD.service,
    version: BUILD.version,
    build: BUILD.build,
    commit: BUILD.commit,
    started_at: BUILD.started_at,
    time: new Date().toISOString(),
    uptime_s: Math.round(process.uptime()),
  };
  try {
    await mysqlDb.getPool().query("SELECT 1");
    out.mysql = { ok: true, ...mysqlDb.status() };
    // Content presence — confirms the database is not just connected but populated.
    try {
      const db = await getDb();
      const names = ["projects", "posts", "faqs", "team", "updates", "uploads", "site_content", "leads"];
      const content = {};
      for (const n of names) content[n] = await db.collection(n).countDocuments({});
      out.content = content;
    } catch (e) {
      out.content = { error: (e && e.message) || String(e) };
    }
  } catch (e) {
    out.mysql = { ok: false, error: e.code || e.message, ...mysqlDb.status() };
    out.status = "degraded";
  }
  try {
    out.mongo = await sync.pingMongo();
  } catch (e) {
    out.mongo = { configured: true, ok: false, error: e.message };
  }
  res.status(out.mysql.ok ? 200 : 503).json(out);
});

r.get("/projects", wrap(async (req, res) => {
  const db = await getDb();
  const q = { visible: { $ne: false } };
  const { status, type, city, featured, hot_selling, search, sort = "order" } = req.query;
  if (status) q.status = status;
  if (type) q.type = type;
  if (city) q.city = city;
  if (featured !== undefined) q.featured = featured === "true";
  if (hot_selling !== undefined) q.hot_selling = hot_selling === "true";
  if (search) {
    const rx = { $regex: search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
    q.$or = [{ name: rx }, { location: rx }, { city: rx }, { description: rx }, { type: rx }];
  }
  let docs = await db.collection("projects").find(q, { projection: { _id: 0 } }).limit(300).toArray();
  const rank = { ONGOING: 0, DELIVERED: 1, UPCOMING: 2 };
  if (sort === "status") docs.sort((a, b) => (rank[a.status] ?? 9) - (rank[b.status] ?? 9) || (a.order ?? 99) - (b.order ?? 99));
  else if (sort === "name") docs.sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  else docs.sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
  res.json(docs);
}));

r.get("/projects/:slug", wrap(async (req, res) => {
  const db = await getDb();
  let doc = await db.collection("projects").findOne({ slug: req.params.slug }, { projection: { _id: 0 } });
  if (!doc) doc = await db.collection("projects").findOne({ id: req.params.slug }, { projection: { _id: 0 } });
  if (!doc) return res.status(404).json({ detail: "Project not found" });
  res.json(doc);
}));

r.get("/content", wrap(async (req, res) => {
  const db = await getDb();
  const doc = await db.collection("site_content").findOne({ key: "main" }, { projection: { _id: 0 } });
  if (!doc) return res.status(404).json({ detail: "Content not found" });
  res.json(doc);
}));

r.get("/team", wrap(async (req, res) => {
  const db = await getDb();
  const docs = await db.collection("team").find({}, { projection: { _id: 0 } }).toArray();
  docs.sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
  res.json(docs);
}));

r.get("/faqs", wrap(async (req, res) => {
  const db = await getDb();
  const docs = await db.collection("faqs").find({}, { projection: { _id: 0 } }).toArray();
  docs.sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
  res.json(docs);
}));

r.get("/posts", wrap(async (req, res) => {
  const db = await getDb();
  const q = { published: true };
  if (req.query.category && req.query.category !== "All") q.category = req.query.category;
  const docs = await db.collection("posts").find(q, { projection: { _id: 0 } }).toArray();
  docs.sort((a, b) => (b.date || "").localeCompare(a.date || ""));
  res.json(docs);
}));

r.get("/posts/:slug", wrap(async (req, res) => {
  const db = await getDb();
  const doc = await db.collection("posts").findOne({ slug: req.params.slug }, { projection: { _id: 0 } });
  if (!doc) return res.status(404).json({ detail: "Post not found" });
  res.json(doc);
}));

r.get("/updates", wrap(async (req, res) => {
  const db = await getDb();
  const q = { published: true };
  const docs = await db.collection("updates").find(q, { projection: { _id: 0 } }).toArray();
  docs.sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (b.date || "").localeCompare(a.date || ""));
  res.json(docs);
}));

// Public "What's New" build history (published entries, newest/highest order first).
r.get("/build-history", wrap(async (req, res) => {
  const db = await getDb();
  const docs = await db.collection("build_history").find({ published: { $ne: false } }, { projection: { _id: 0 } }).toArray();
  docs.sort((a, b) => (b.order ?? 0) - (a.order ?? 0) || (b.created_at || "").localeCompare(a.created_at || ""));
  res.json(docs);
}));

r.post("/auth/session", wrap(async (req, res) => {
  const sid = req.headers["x-session-id"] || (req.body || {}).session_id;
  if (!sid) return res.status(400).json({ detail: "Missing session id" });
  const resp = await fetch("https://demobackend.emergentagent.com/auth/v1/env/oauth/session-data", { headers: { "X-Session-ID": sid } });
  if (!resp.ok) return res.status(401).json({ detail: "Invalid session" });
  const data = await resp.json();
  const db = await getDb();
  let user = await db.collection("users").findOne({ email: data.email }, { projection: { _id: 0 } });
  if (!user) {
    user = { user_id: `user_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, email: data.email, name: data.name, picture: data.picture, created_at: nowIso() };
    await db.collection("users").insertOne({ ...user });
  } else {
    await db.collection("users").updateOne({ email: data.email }, { $set: { name: data.name, picture: data.picture } });
    user.name = data.name; user.picture = data.picture;
  }
  const token = data.session_token;
  await db.collection("user_sessions").insertOne({ user_id: user.user_id, session_token: token, expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000), created_at: nowIso() });
  res.cookie("session_token", token, { httpOnly: true, secure: true, sameSite: "none", path: "/", maxAge: 7 * 24 * 60 * 60 * 1000 });
  res.json({ user });
}));
r.get("/auth/me", wrap(async (req, res) => {
  const u = await currentUser(req);
  if (!u) return res.status(401).json({ detail: "Not authenticated" });
  res.json(u);
}));
r.post("/auth/logout", wrap(async (req, res) => {
  const t = parseCookies(req).session_token;
  if (t) { const db = await getDb(); await db.collection("user_sessions").deleteOne({ session_token: t }); }
  res.clearCookie("session_token", { path: "/", sameSite: "none", secure: true });
  res.json({ success: true });
}));

// ---- Member area: saved favourites ----
// Favourite slugs are stored as an array on the user document.
r.get("/me/favorites", requireUser, wrap(async (req, res) => {
  const db = await getDb();
  const slugs = Array.isArray(req.user.favorites) ? req.user.favorites : [];
  res.json({ slugs });
}));

// Return the full (visible) project objects for the user's favourites, ordered
// to match the public listing shape so <ProjectCard> can render them directly.
r.get("/me/favorites/projects", requireUser, wrap(async (req, res) => {
  const db = await getDb();
  const slugs = Array.isArray(req.user.favorites) ? req.user.favorites : [];
  if (!slugs.length) return res.json([]);
  const docs = await db.collection("projects")
    .find({ slug: { $in: slugs }, visible: { $ne: false } }, { projection: { _id: 0 } })
    .toArray();
  docs.sort((a, b) => slugs.indexOf(a.slug) - slugs.indexOf(b.slug));
  res.json(docs);
}));

r.post("/me/favorites", requireUser, wrap(async (req, res) => {
  const db = await getDb();
  const slug = String((req.body || {}).slug || "").trim();
  if (!slug) return res.status(400).json({ detail: "Missing project slug" });
  const exists = await db.collection("projects").findOne({ slug }, { projection: { _id: 1 } });
  if (!exists) return res.status(404).json({ detail: "Project not found" });
  await db.collection("users").updateOne({ user_id: req.user.user_id }, { $addToSet: { favorites: slug } });
  const u = await db.collection("users").findOne({ user_id: req.user.user_id }, { projection: { _id: 0, favorites: 1 } });
  res.json({ slugs: (u && u.favorites) || [] });
}));

r.delete("/me/favorites/:slug", requireUser, wrap(async (req, res) => {
  const db = await getDb();
  await db.collection("users").updateOne({ user_id: req.user.user_id }, { $pull: { favorites: req.params.slug } });
  const u = await db.collection("users").findOne({ user_id: req.user.user_id }, { projection: { _id: 0, favorites: 1 } });
  res.json({ slugs: (u && u.favorites) || [] });
}));

// ---- Member area: my enquiry history (leads + site visits) ----
r.get("/me/inquiries", requireUser, wrap(async (req, res) => {
  const db = await getDb();
  const email = (req.user.email || "").toLowerCase();
  const matchByUser = { $or: [{ user_id: req.user.user_id }] };
  if (email) matchByUser.$or.push({ email_lower: email });
  const leads = await db.collection("leads").find(matchByUser, { projection: { _id: 0 } }).sort({ created_at: -1 }).limit(200).toArray();
  const visits = await db.collection("site_visits").find(matchByUser, { projection: { _id: 0 } }).sort({ created_at: -1 }).limit(200).toArray();
  const items = [
    ...leads.map((l) => ({ ...l, kind: "enquiry" })),
    ...visits.map((v) => ({ ...v, kind: "visit" })),
  ].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  res.json(items);
}));

r.post("/chat", wrap(async (req, res) => {
  const db = await getDb();
  const b = req.body || {};
  const history = Array.isArray(b.messages) ? b.messages.slice(-12) : [];
  const content = await db.collection("site_content").findOne({ key: "main" }, { projection: { _id: 0 } });
  const projects = await db.collection("projects").find({ visible: { $ne: false } }, { projection: { _id: 0 } }).toArray();
  const projLines = projects.map((p) => `- ${p.name} (${p.status}, ${p.type}) in ${p.location || p.city || ""}; ${p.price_range || "price on request"}; config: ${(p.unit_types || []).join(", ")}`).join("\n");
  const ai = content?.ai || {};
  const sys = `You are the virtual concierge for ${content?.brand_name || "Homeland Group"}, a premium real-estate developer. Answer helpfully and concisely (2-5 sentences) about our projects, locations, pricing, amenities, and how to enquire or book a visit. If you are unsure, invite the visitor to enquire. Never invent specific prices, RERA numbers, dates, or figures that are not listed below.

FORMATTING RULES (very important): Reply in plain text only. Do NOT use any Markdown or special formatting characters whatsoever — no asterisks (*), no bold, no italics, no hash signs (#), no backticks, no bullet dashes (-), and no emojis. When listing several projects or points, write them as a clean numbered series, one per line like "1. ...", "2. ...". Keep it natural and easy to read.

Contact: phone ${content?.contact_phone || "-"}, email ${content?.contact_email || "-"}, WhatsApp ${content?.contact_whatsapp || "-"}.\n\nProjects:\n${projLines || "(none listed)"}`;
  const messages = [{ role: "system", content: sys }, ...history.filter((m) => m && (m.role === "user" || m.role === "assistant") && m.content).map((m) => ({ role: m.role, content: String(m.content).slice(0, 2000) }))];
  if (!messages.some((m) => m.role === "user")) return res.status(400).json({ detail: "No user message" });
  try {
    const reply = await callLLM(messages, { provider: ai.provider || "openai", model: ai.model || "gpt-5.4" });
    res.json({ reply });
  } catch (e) {
    console.error("chat error", e.message);
    res.status(503).json({ detail: "The assistant is unavailable right now. Please try again or contact us directly." });
  }
}));

r.get("/uploads/:filename", wrap(async (req, res) => {
  const db = await getDb();
  const f = await db.collection("uploads").findOne({ filename: req.params.filename });
  if (!f) return res.status(404).json({ detail: "File not found" });
  res.setHeader("Content-Type", f.contentType || "application/octet-stream");
  res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
  res.send(Buffer.from(f.data, "base64"));
}));

r.get("/rera", wrap(async (req, res) => {
  const db = await getDb();
  const docs = await db.collection("projects").find({}, { projection: { _id: 0 } }).toArray();
  const out = docs.map((d) => ({
    project: d.name, slug: d.slug, status: d.status, location: d.location,
    rera_numbers: d.rera_numbers || [], rera_registered_date: d.rera_registered_date || "",
    rera_certificate_url: d.rera_certificate_url || "",
  }));
  out.sort((a, b) => (a.project || "").localeCompare(b.project || ""));
  res.json(out);
}));

r.get("/brochures", wrap(async (req, res) => {
  const db = await getDb();
  const docs = await db.collection("projects").find({}, { projection: { _id: 0 } }).toArray();
  const out = docs.map((d) => ({
    project: d.name, slug: d.slug, status: d.status, location: d.location,
    type: d.type, hero_image: d.hero_image, brochure_url: d.brochure_url || "", order: d.order ?? 99,
  }));
  out.sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
  res.json(out);
}));

r.post("/leads", wrap(async (req, res) => {
  const db = await getDb();
  const b = req.body || {};
  const u = await currentUser(req);
  const lead = {
    id: uuid(), name: b.name, email: b.email, phone: b.phone,
    project: b.project || "Any", requirement: b.requirement || "Residential",
    budget: b.budget || "", message: b.message || "",
    preferred_contact_time: b.preferred_contact_time || "", status: "new", created_at: nowIso(),
    email_lower: String(b.email || "").toLowerCase(),
    user_id: u ? u.user_id : null,
    // Attribution for the promotions lead-generation comparison.
    city: b.city || "", source: b.source || b.utm_source || "website", campaign: b.campaign || b.utm_campaign || "",
  };
  if (!b.website) await db.collection("leads").insertOne({ ...lead });
  res.json(lead);
}));

r.post("/site-visits", wrap(async (req, res) => {
  const db = await getDb();
  const b = req.body || {};
  const u = await currentUser(req);
  const visit = {
    id: uuid(), name: b.name, email: b.email, phone: b.phone, project: b.project || "Any",
    visit_date: b.visit_date || "", time_slot: b.time_slot || "", guests: b.guests || "",
    notes: b.notes || "", status: "new", created_at: nowIso(),
    email_lower: String(b.email || "").toLowerCase(),
    user_id: u ? u.user_id : null,
  };
  if (!b.website) await db.collection("site_visits").insertOne({ ...visit });
  res.json(visit);
}));

// -------- Admin: auth (credentials come from ADMIN_USERNAME / ADMIN_PASSWORD env) --------
r.post("/admin/login", wrap(async (req, res) => {
  const b = req.body || {};
  const username = String(b.username || b.email || "").trim();
  const password = String(b.password || "");
  const okUser = [ADMIN_USERNAME, ADMIN_EMAIL]
    .filter(Boolean)
    .map((s) => String(s).toLowerCase())
    .includes(username.toLowerCase());
  const okPass = password === String(ADMIN_PASSWORD);
  if (!okUser || !okPass) return res.status(401).json({ detail: "Invalid username or password" });
  const token = signToken(ADMIN_USERNAME);
  // Set a secure httpOnly cookie (primary). access_token is still returned for
  // backward compatibility but the frontend no longer stores it.
  res.cookie("admin_token", token, ADMIN_COOKIE_OPTS);
  res.json({ access_token: token, token_type: "cookie", username: ADMIN_USERNAME, email: ADMIN_EMAIL });
}));

r.post("/admin/logout", (req, res) => {
  res.clearCookie("admin_token", { path: "/", sameSite: "none", secure: true });
  res.json({ ok: true });
});

r.get("/admin/me", requireAdmin, (req, res) => res.json(req.admin));

// Manually trigger a Mongo->MySQL mirror pass (source of truth = MongoDB).
// No-op (returns {disabled:true}) unless MONGO_URL is configured on the server.
r.post("/admin/sync/run", requireAdmin, wrap(async (req, res) => {
  const result = await sync.syncOnce();
  if (result && result.ok === false) return res.status(502).json({ detail: "Sync failed: " + result.error });
  if (result && result.disabled) return res.status(409).json({ detail: result.reason || "Mongo mirror is off. MySQL is the source of truth." });
  res.json(result);
}));

// Sync panel data: current config, last-run state, Mongo connectivity and
// live MySQL record counts per collection.
r.get("/admin/sync/status", requireAdmin, wrap(async (req, res) => {
  const db = await getDb();
  const counts = {};
  for (const name of mysqlDb.COLLECTIONS) {
    try { counts[name] = await db.collection(name).countDocuments({}); }
    catch (e) { counts[name] = null; }
  }
  const mongo = await sync.pingMongo();
  res.json({ ...sync.status(), mongo, counts });
}));

r.get("/admin/stats", requireAdmin, wrap(async (req, res) => {
  const db = await getDb();
  const P = db.collection("projects");
  res.json({
    total_projects: await P.countDocuments({}),
    delivered: await P.countDocuments({ status: "DELIVERED" }),
    ongoing: await P.countDocuments({ status: "ONGOING" }),
    upcoming: await P.countDocuments({ status: "UPCOMING" }),
    total_leads: await db.collection("leads").countDocuments({}),
    new_leads: await db.collection("leads").countDocuments({ status: "new" }),
    total_visits: await db.collection("site_visits").countDocuments({}),
    new_visits: await db.collection("site_visits").countDocuments({ status: "new" }),
  });
}));

// -------- Admin: projects --------
const projectDefaults = (b) => ({
  name: b.name, slug: b.slug || slugify(b.name), tagline: b.tagline || "", status: b.status || "UPCOMING",
  possession: b.possession || "", delivery_year: b.delivery_year || "", location: b.location || "",
  full_address: b.full_address || "", city: b.city || "", type: b.type || "Residential",
  unit_types: b.unit_types || [], key_units: b.key_units || "", price_range: b.price_range || "",
  rera_numbers: b.rera_numbers || [], rera_registered_date: b.rera_registered_date || "",
  rera_certificate_url: b.rera_certificate_url || "", amenities: b.amenities || [], description: b.description || "",
  highlights: b.highlights || [], hero_image: b.hero_image || "", logo_image: b.logo_image || "",
  gallery: b.gallery || [], video_url: b.video_url || "", brochure_url: b.brochure_url || "",
  map_lat: b.map_lat ?? null, map_lng: b.map_lng ?? null, landmarks: b.landmarks || [],
  land_area: b.land_area || "", unit_area: b.unit_area || "", floor_count: b.floor_count || "",
  specifications: b.specifications || "", internal_features: b.internal_features || [], external_features: b.external_features || [],
  unit_categories: b.unit_categories || [],
  show_in_slider: !!b.show_in_slider, slider_order: b.slider_order ?? 99,
  featured: !!b.featured, hot_selling: !!b.hot_selling, order: b.order ?? 99,
  visible: b.visible !== false,
});

r.post("/admin/projects", requireAdmin, wrap(async (req, res) => {
  const db = await getDb();
  const data = projectDefaults(req.body || {});
  const id = uuid();
  if (await db.collection("projects").findOne({ slug: data.slug })) data.slug = `${data.slug}-${id.slice(0, 6)}`;
  const doc = { ...data, id, created_at: nowIso(), updated_at: nowIso() };
  await db.collection("projects").insertOne({ ...doc });
  pingIndexNow([`/projects/${doc.slug}`, "/projects"]);
  res.json(doc);
}));

r.put("/admin/projects/:id", requireAdmin, wrap(async (req, res) => {
  const db = await getDb();
  const existing = await db.collection("projects").findOne({ id: req.params.id }, { projection: { _id: 0 } });
  if (!existing) return res.status(404).json({ detail: "Project not found" });
  const data = projectDefaults(req.body || {});
  const doc = { ...data, id: req.params.id, created_at: existing.created_at || nowIso(), updated_at: nowIso() };
  await db.collection("projects").replaceOne({ id: req.params.id }, { ...doc });
  pingIndexNow([`/projects/${doc.slug}`, "/projects"]);
  res.json(doc);
}));

r.delete("/admin/projects/:id", requireAdmin, wrap(async (req, res) => {
  const db = await getDb();
  const del = await db.collection("projects").deleteOne({ id: req.params.id });
  if (!del.deletedCount) return res.status(404).json({ detail: "Project not found" });
  pingIndexNow(["/projects"]);
  res.json({ success: true });
}));

r.get("/admin/projects", requireAdmin, wrap(async (req, res) => {
  const db = await getDb();
  const docs = await db.collection("projects").find({}, { projection: { _id: 0 } }).limit(500).toArray();
  docs.sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
  res.json(docs);
}));

// -------- Admin: leads --------
r.get("/admin/leads", requireAdmin, wrap(async (req, res) => {
  const db = await getDb();
  const docs = await db.collection("leads").find({}, { projection: { _id: 0 } }).sort({ created_at: -1 }).limit(1000).toArray();
  docs.sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""));
  res.json(docs);
}));
r.put("/admin/leads/:id", requireAdmin, wrap(async (req, res) => {
  const db = await getDb();
  const u = await db.collection("leads").updateOne({ id: req.params.id }, { $set: { status: (req.body || {}).status || "new" } });
  if (!u.matchedCount) return res.status(404).json({ detail: "Lead not found" });
  res.json(await db.collection("leads").findOne({ id: req.params.id }, { projection: { _id: 0 } }));
}));
r.delete("/admin/leads/:id", requireAdmin, wrap(async (req, res) => {
  const db = await getDb();
  const del = await db.collection("leads").deleteOne({ id: req.params.id });
  if (!del.deletedCount) return res.status(404).json({ detail: "Lead not found" });
  res.json({ success: true });
}));

// -------- Admin: site visits --------
r.get("/admin/site-visits", requireAdmin, wrap(async (req, res) => {
  const db = await getDb();
  const docs = await db.collection("site_visits").find({}, { projection: { _id: 0 } }).toArray();
  docs.sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""));
  res.json(docs);
}));
r.put("/admin/site-visits/:id", requireAdmin, wrap(async (req, res) => {
  const db = await getDb();
  const u = await db.collection("site_visits").updateOne({ id: req.params.id }, { $set: { status: (req.body || {}).status || "new" } });
  if (!u.matchedCount) return res.status(404).json({ detail: "Site visit not found" });
  res.json(await db.collection("site_visits").findOne({ id: req.params.id }, { projection: { _id: 0 } }));
}));
r.delete("/admin/site-visits/:id", requireAdmin, wrap(async (req, res) => {
  const db = await getDb();
  const del = await db.collection("site_visits").deleteOne({ id: req.params.id });
  if (!del.deletedCount) return res.status(404).json({ detail: "Site visit not found" });
  res.json({ success: true });
}));

// Manually run today's site-visit reminder digest (for testing / on-demand resend).
r.post("/admin/visit-reminders/run", requireAdmin, wrap(async (req, res) => {
  const force = !!(req.body || {}).force;
  try {
    const result = await runVisitReminders({ force });
    res.json(result);
  } catch (e) {
    if (e.billing) return res.status(503).json({ detail: e.message });
    console.error("visit reminder run failed", e.message);
    res.status(502).json({ detail: "Could not send reminders: " + e.message });
  }
}));

// -------- Admin: content --------
r.put("/admin/content", requireAdmin, wrap(async (req, res) => {
  const db = await getDb();
  const body = { ...(req.body || {}) };
  delete body._id;
  body.key = "main";
  await db.collection("site_content").replaceOne({ key: "main" }, body, { upsert: true });
  res.json(await db.collection("site_content").findOne({ key: "main" }, { projection: { _id: 0 } }));
}));

// -------- Admin: team --------
r.post("/admin/team", requireAdmin, wrap(async (req, res) => {
  const db = await getDb();
  const b = req.body || {};
  const doc = { id: b.id || uuid(), name: b.name, role: b.role, expertise: b.expertise || "", bio: b.bio || "", image: b.image || "", order: b.order ?? 99 };
  await db.collection("team").insertOne({ ...doc });
  res.json(doc);
}));
r.put("/admin/team/:id", requireAdmin, wrap(async (req, res) => {
  const db = await getDb();
  const b = req.body || {};
  const doc = { id: req.params.id, name: b.name, role: b.role, expertise: b.expertise || "", bio: b.bio || "", image: b.image || "", order: b.order ?? 99 };
  const u = await db.collection("team").replaceOne({ id: req.params.id }, { ...doc });
  if (!u.matchedCount) return res.status(404).json({ detail: "Team member not found" });
  res.json(doc);
}));
r.delete("/admin/team/:id", requireAdmin, wrap(async (req, res) => {
  const db = await getDb();
  const del = await db.collection("team").deleteOne({ id: req.params.id });
  if (!del.deletedCount) return res.status(404).json({ detail: "Team member not found" });
  res.json({ success: true });
}));

// -------- Admin: faqs --------
r.post("/admin/faqs", requireAdmin, wrap(async (req, res) => {
  const db = await getDb();
  const b = req.body || {};
  const doc = { id: uuid(), q: b.q || "", a: b.a || "", order: b.order ?? 99 };
  await db.collection("faqs").insertOne({ ...doc });
  res.json(doc);
}));
r.put("/admin/faqs/:id", requireAdmin, wrap(async (req, res) => {
  const db = await getDb();
  const b = req.body || {};
  await db.collection("faqs").updateOne({ id: req.params.id }, { $set: { q: b.q || "", a: b.a || "", order: b.order ?? 99 } });
  res.json(await db.collection("faqs").findOne({ id: req.params.id }, { projection: { _id: 0 } }));
}));
r.delete("/admin/faqs/:id", requireAdmin, wrap(async (req, res) => {
  const db = await getDb();
  await db.collection("faqs").deleteOne({ id: req.params.id });
  res.json({ success: true });
}));

// -------- Admin: upload (stored in MySQL) --------
r.post("/admin/upload", requireAdmin, upload.single("file"), wrap(async (req, res) => {
  const db = await getDb();
  if (!req.file) return res.status(400).json({ detail: "No file" });
  const orig = req.file.originalname || "";
  const ext = ("." + (orig.split(".").pop() || "")).toLowerCase();
  if (!ALLOWED_EXT.includes(ext)) return res.status(400).json({ detail: `Unsupported file type: ${ext}` });
  const filename = `${uuid().replace(/-/g, "")}${ext}`;
  await db.collection("uploads").insertOne({
    filename, contentType: req.file.mimetype, data: req.file.buffer.toString("base64"), created_at: nowIso(),
  });
  res.json({ url: `/api/uploads/${filename}`, filename });
}));

// -------- Admin: posts --------
r.get("/admin/posts", requireAdmin, wrap(async (req, res) => {
  const db = await getDb();
  const docs = await db.collection("posts").find({}, { projection: { _id: 0 } }).toArray();
  docs.sort((a, b) => (b.date || "").localeCompare(a.date || ""));
  res.json(docs);
}));
const postDefaults = (b) => ({
  title: b.title, slug: b.slug || slugify(b.title), category: b.category || "Blog", excerpt: b.excerpt || "",
  content: b.content || "", cover_image: b.cover_image || "", author: b.author || "Homeland Group",
  date: b.date || nowIso().slice(0, 10), published: b.published !== false,
  auto_seo: b.auto_seo !== false,
  meta_title: b.meta_title || "", meta_description: b.meta_description || "",
  keywords: Array.isArray(b.keywords) ? b.keywords : [], social_caption: b.social_caption || "",
});

// Auto-fill SEO on save when enabled and fields are blank (never blocks the save).
async function applyAutoSeo(data) {
  if (!data.auto_seo) return data;
  if (data.meta_title && data.meta_description) return data; // respect manual input
  try {
    const seo = await generateSeo({ kind: `${data.category || "blog"} post`, title: data.title, body: data.content || data.excerpt });
    return {
      ...data,
      meta_title: data.meta_title || seo.meta_title,
      meta_description: data.meta_description || seo.meta_description,
      keywords: (data.keywords && data.keywords.length) ? data.keywords : seo.keywords,
      social_caption: data.social_caption || seo.social_caption,
      seo_generated_at: seo.generated_at,
    };
  } catch (e) { console.warn("[seo] auto-generate skipped:", e.message); return data; }
}
r.post("/admin/posts", requireAdmin, wrap(async (req, res) => {
  const db = await getDb();
  let data = postDefaults(req.body || {});
  data = await applyAutoSeo(data);
  const id = uuid();
  if (await db.collection("posts").findOne({ slug: data.slug })) data.slug = `${data.slug}-${id.slice(0, 6)}`;
  const doc = { ...data, id, created_at: nowIso(), updated_at: nowIso() };
  await db.collection("posts").insertOne({ ...doc });
  pingIndexNow([`/insights/${doc.slug}`, "/insights"]);
  res.json(doc);
}));
r.put("/admin/posts/:id", requireAdmin, wrap(async (req, res) => {
  const db = await getDb();
  const existing = await db.collection("posts").findOne({ id: req.params.id }, { projection: { _id: 0 } });
  if (!existing) return res.status(404).json({ detail: "Post not found" });
  let data = postDefaults(req.body || {});
  data = await applyAutoSeo(data);
  const doc = { ...data, id: req.params.id, created_at: existing.created_at || nowIso(), updated_at: nowIso() };
  await db.collection("posts").replaceOne({ id: req.params.id }, { ...doc });
  pingIndexNow([`/insights/${doc.slug}`, "/insights"]);
  res.json(doc);
}));

// On-demand SEO generation for the admin "Generate with AI" button (preview before save).
r.post("/admin/seo/generate", requireAdmin, wrap(async (req, res) => {
  const b = req.body || {};
  if (!b.title && !b.body) return res.status(400).json({ detail: "Provide a title or body to generate SEO" });
  try {
    const seo = await generateSeo({ kind: b.kind || "blog post", title: b.title || "", body: b.body || "", extra: b.extra || "" });
    res.json(seo);
  } catch (e) { res.status(502).json({ detail: e.message || "SEO generation failed" }); }
}));
r.delete("/admin/posts/:id", requireAdmin, wrap(async (req, res) => {
  const db = await getDb();
  const del = await db.collection("posts").deleteOne({ id: req.params.id });
  if (!del.deletedCount) return res.status(404).json({ detail: "Post not found" });
  pingIndexNow(["/insights"]);
  res.json({ success: true });
}));

// -------- Admin: updates (daily feed) --------
r.get("/admin/updates", requireAdmin, wrap(async (req, res) => {
  const db = await getDb();
  const docs = await db.collection("updates").find({}, { projection: { _id: 0 } }).toArray();
  docs.sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (b.date || "").localeCompare(a.date || ""));
  res.json(docs);
}));
const updateDefaults = (b) => ({
  title: b.title, category: b.category || "Update", excerpt: b.excerpt || "", body: b.body || "",
  image: b.image || "", link_type: b.link_type || "none", project_slug: b.project_slug || "",
  external_url: b.external_url || "", social_platform: b.social_platform || "", venue: b.venue || "",
  date: b.date || nowIso().slice(0, 10), pinned: !!b.pinned, published: b.published !== false,
});
r.post("/admin/updates", requireAdmin, wrap(async (req, res) => {
  const db = await getDb();
  const data = updateDefaults(req.body || {});
  const doc = { ...data, id: uuid(), created_at: nowIso(), updated_at: nowIso() };
  await db.collection("updates").insertOne({ ...doc });
  res.json(doc);
}));
r.put("/admin/updates/:id", requireAdmin, wrap(async (req, res) => {
  const db = await getDb();
  const existing = await db.collection("updates").findOne({ id: req.params.id }, { projection: { _id: 0 } });
  if (!existing) return res.status(404).json({ detail: "Update not found" });
  const data = updateDefaults(req.body || {});
  const doc = { ...data, id: req.params.id, created_at: existing.created_at || nowIso(), updated_at: nowIso() };
  await db.collection("updates").replaceOne({ id: req.params.id }, { ...doc });
  res.json(doc);
}));
r.delete("/admin/updates/:id", requireAdmin, wrap(async (req, res) => {
  const db = await getDb();
  const del = await db.collection("updates").deleteOne({ id: req.params.id });
  if (!del.deletedCount) return res.status(404).json({ detail: "Update not found" });
  res.json({ success: true });
}));

// -------- Admin: promotions (multi-platform campaign scheduler + insights) --------
// Layer A: full CRUD, multi-platform targeting, scheduling and a comparison
// dashboard (insights entered here). Layer B wires each platform's real
// auto-posting + live stats once that platform's credentials are connected.
const PROMO_PLATFORMS = ["facebook", "instagram", "whatsapp", "google_ads", "linkedin", "twitter", "youtube"];
const promoDefaults = (b) => {
  const platforms = Array.isArray(b.platforms) ? b.platforms.filter((p) => PROMO_PLATFORMS.includes(p)) : [];
  // Per-platform insight numbers (admin-entered in Layer A, auto-pulled in Layer B).
  const insights = {};
  for (const p of PROMO_PLATFORMS) {
    const src = (b.insights && b.insights[p]) || {};
    insights[p] = {
      reach: Number(src.reach) || 0,
      clicks: Number(src.clicks) || 0,
      leads: Number(src.leads) || 0,
      spend: Number(src.spend) || 0,
    };
  }
  return {
    title: b.title, message: b.message || "", image: b.image || "",
    platforms, scheduled_at: b.scheduled_at || "",
    project: b.project || "", lead_goal: Number(b.lead_goal) || 0,
    status: ["draft", "scheduled", "posted", "failed"].includes(b.status) ? b.status : "draft",
    insights,
  };
};
r.get("/admin/promotions", requireAdmin, wrap(async (req, res) => {
  const db = await getDb();
  const docs = await db.collection("promotions").find({}, { projection: { _id: 0 } }).toArray();
  docs.sort((a, b) => (b.scheduled_at || b.created_at || "").localeCompare(a.scheduled_at || a.created_at || ""));
  res.json(docs);
}));
r.post("/admin/promotions", requireAdmin, wrap(async (req, res) => {
  const db = await getDb();
  const data = promoDefaults(req.body || {});
  if (!data.title) return res.status(400).json({ detail: "Title is required" });
  const doc = { ...data, id: uuid(), created_at: nowIso(), updated_at: nowIso() };
  await db.collection("promotions").insertOne({ ...doc });
  res.json(doc);
}));
r.put("/admin/promotions/:id", requireAdmin, wrap(async (req, res) => {
  const db = await getDb();
  const existing = await db.collection("promotions").findOne({ id: req.params.id }, { projection: { _id: 0 } });
  if (!existing) return res.status(404).json({ detail: "Promotion not found" });
  const data = promoDefaults(req.body || {});
  if (!data.title) return res.status(400).json({ detail: "Title is required" });
  const doc = { ...data, id: req.params.id, created_at: existing.created_at || nowIso(), updated_at: nowIso() };
  await db.collection("promotions").replaceOne({ id: req.params.id }, { ...doc });
  res.json(doc);
}));
r.delete("/admin/promotions/:id", requireAdmin, wrap(async (req, res) => {
  const db = await getDb();
  const del = await db.collection("promotions").deleteOne({ id: req.params.id });
  if (!del.deletedCount) return res.status(404).json({ detail: "Promotion not found" });
  res.json({ success: true });
}));

// Promotion vs lead-generation comparison. Attributes leads to each campaign by
// matching project (when set) within the campaign's active window, and combines
// with per-platform reach/clicks/spend to compute cost-per-lead.
r.get("/admin/promotions/leads-comparison", requireAdmin, wrap(async (req, res) => {
  const db = await getDb();
  const promos = await db.collection("promotions").find({}, { projection: { _id: 0 } }).toArray();
  const leads = await db.collection("leads").find({}, { projection: { _id: 0 } }).toArray();
  const norm = (s) => String(s || "").toLowerCase().trim();
  const rows = promos.map((p) => {
    const since = p.scheduled_at ? new Date(p.scheduled_at).getTime() : (p.created_at ? new Date(p.created_at).getTime() : 0);
    const projKey = norm(p.project);
    const attributed = leads.filter((l) => {
      const t = l.created_at ? new Date(l.created_at).getTime() : 0;
      if (t < since) return false;
      if (l.campaign && norm(l.campaign) === norm(p.id)) return true; // explicit tag wins
      if (!projKey) return true; // campaign not tied to a project => all leads in window
      return norm(l.project) === projKey;
    });
    const ins = p.insights || {};
    const totals = Object.values(ins).reduce((t, v) => ({
      reach: t.reach + (Number(v.reach) || 0),
      clicks: t.clicks + (Number(v.clicks) || 0),
      spend: t.spend + (Number(v.spend) || 0),
      platform_leads: t.platform_leads + (Number(v.leads) || 0),
    }), { reach: 0, clicks: 0, spend: 0, platform_leads: 0 });
    const leadCount = attributed.length;
    return {
      id: p.id, title: p.title, project: p.project || "", status: p.status,
      scheduled_at: p.scheduled_at, platforms: p.platforms || [], lead_goal: p.lead_goal || 0,
      reach: totals.reach, clicks: totals.clicks, spend: totals.spend,
      platform_leads: totals.platform_leads,
      leads: leadCount,
      cost_per_lead: totals.spend > 0 && leadCount > 0 ? Math.round((totals.spend / leadCount) * 100) / 100 : null,
      conversion_rate: totals.clicks > 0 ? Math.round((leadCount / totals.clicks) * 1000) / 10 : null,
    };
  });
  rows.sort((a, b) => b.leads - a.leads);
  const summary = rows.reduce((t, r2) => ({
    reach: t.reach + r2.reach, clicks: t.clicks + r2.clicks, spend: t.spend + r2.spend, leads: t.leads + r2.leads,
  }), { reach: 0, clicks: 0, spend: 0, leads: 0 });
  res.json({ rows, summary });
}));

// -------- Instagram -> Social blog auto-import (with auto-SEO) --------
// Pulls the connected Instagram Business account's recent posts and saves any
// new ones as published "Social" blog entries, each with AI-generated SEO.
// Idempotent: de-duplicated by instagram_id so re-running never creates copies.
async function importInstagramPosts({ limit = 25, withSeo = true } = {}) {
  const media = await integrations.getInstagramMedia({ limit });
  if (!media.length) return { configured: integrations.metaInstagramConfigured(), imported: 0, skipped: 0 };
  const db = await getDb();
  let imported = 0, skipped = 0;
  for (const m of media) {
    const exists = await db.collection("posts").findOne({ instagram_id: m.id }, { projection: { _id: 1 } });
    if (exists) { skipped++; continue; }
    const caption = (m.caption || "").trim();
    const firstLine = caption.split("\n").map((s) => s.trim()).find(Boolean) || "Homeland Group on Instagram";
    const title = firstLine.replace(/#[^\s#]+/g, "").trim().slice(0, 90) || "Homeland Group on Instagram";
    const base = slugify(title) || `instagram-${m.id}`;
    let slug = base;
    if (await db.collection("posts").findOne({ slug }, { projection: { _id: 1 } })) slug = `${base}-${String(m.id).slice(-6)}`;
    let seo = { meta_title: "", meta_description: "", keywords: [], social_caption: caption.slice(0, 400) };
    if (withSeo) { try { seo = await generateSeo({ kind: "Instagram social post", title, body: caption }); } catch (e) { console.warn("[instagram] seo skipped:", e.message); } }
    const doc = {
      id: uuid(), title, slug, category: "Social",
      excerpt: caption.replace(/\s+/g, " ").trim().slice(0, 180),
      content: caption, cover_image: m.image || "", author: "Homeland Group",
      date: (m.timestamp || nowIso()).slice(0, 10), published: true,
      source: "instagram", instagram_id: m.id, permalink: m.permalink || "",
      auto_seo: true, meta_title: seo.meta_title, meta_description: seo.meta_description,
      keywords: seo.keywords, social_caption: seo.social_caption,
      created_at: nowIso(), updated_at: nowIso(),
    };
    await db.collection("posts").insertOne({ ...doc });
    imported++;
  }
  if (imported) pingIndexNow(["/insights"]);
  console.log(`[instagram] import: ${imported} new, ${skipped} existing`);
  return { configured: true, imported, skipped, total: media.length };
}
r.post("/admin/instagram/import", requireAdmin, wrap(async (req, res) => {
  if (!integrations.metaInstagramConfigured()) {
    return res.status(409).json({ detail: "Instagram is not connected yet. Add your Meta/Instagram credentials to enable auto-import." });
  }
  try {
    const result = await importInstagramPosts({ limit: Number(req.body?.limit) || 25, withSeo: req.body?.seo !== false });
    res.json(result);
  } catch (e) { res.status(502).json({ detail: e.message || "Instagram import failed" }); }
}));

// -------- Admin: build history / "What's New" (editable public changelog) --------
const BH_CATEGORIES = ["projects", "images", "database", "seo", "social", "enquiries", "admin", "quality"];
const bhDefaults = (b) => ({
  title: (b.title || "").trim(),
  desc: (b.desc || "").trim(),
  category: BH_CATEGORIES.includes(b.category) ? b.category : "projects",
  date: b.date || "",
  stage: b.stage || "",
  published: b.published !== false,
  order: Number.isFinite(Number(b.order)) ? Number(b.order) : 0,
});
r.get("/admin/build-history", requireAdmin, wrap(async (req, res) => {
  const db = await getDb();
  const docs = await db.collection("build_history").find({}, { projection: { _id: 0 } }).toArray();
  docs.sort((a, b) => (b.order ?? 0) - (a.order ?? 0) || (b.created_at || "").localeCompare(a.created_at || ""));
  res.json(docs);
}));
r.post("/admin/build-history", requireAdmin, wrap(async (req, res) => {
  const db = await getDb();
  const data = bhDefaults(req.body || {});
  if (!data.title) return res.status(400).json({ detail: "Title is required" });
  // New entries default to the top unless an explicit order is provided.
  if (!req.body || req.body.order === undefined || req.body.order === "") {
    const top = await db.collection("build_history").find({}, { projection: { _id: 0, order: 1 } }).toArray();
    data.order = (top.reduce((m, d) => Math.max(m, d.order || 0), 0) || 0) + 10;
  }
  const doc = { ...data, id: uuid(), created_at: nowIso(), updated_at: nowIso() };
  await db.collection("build_history").insertOne({ ...doc });
  res.json(doc);
}));
r.put("/admin/build-history/:id", requireAdmin, wrap(async (req, res) => {
  const db = await getDb();
  const existing = await db.collection("build_history").findOne({ id: req.params.id }, { projection: { _id: 0 } });
  if (!existing) return res.status(404).json({ detail: "Entry not found" });
  const data = bhDefaults({ ...existing, ...req.body });
  if (!data.title) return res.status(400).json({ detail: "Title is required" });
  const doc = { ...data, id: req.params.id, created_at: existing.created_at || nowIso(), updated_at: nowIso() };
  await db.collection("build_history").replaceOne({ id: req.params.id }, { ...doc });
  res.json(doc);
}));
r.delete("/admin/build-history/:id", requireAdmin, wrap(async (req, res) => {
  const db = await getDb();
  const del = await db.collection("build_history").deleteOne({ id: req.params.id });
  if (!del.deletedCount) return res.status(404).json({ detail: "Entry not found" });
  res.json({ success: true });
}));

// -------- Scheduler webhook: auto-run DUE promotions (platform cron) --------
// Processes EVERY promotion whose scheduled time has passed (multiple projects
// at once), marking each posted and recording a per-platform result. Real
// posting to each platform (Google/Meta/etc.) activates in Layer B once that
// platform is connected; until then each target is recorded as pending.
let _lastCronRun = null;
async function processDuePromotions(runId) {
  if (runId && _lastCronRun === runId) return; // idempotent per delivery
  _lastCronRun = runId;
  const db = await getDb();
  const scheduled = await db.collection("promotions").find({ status: "scheduled" }, { projection: { _id: 0 } }).toArray();
  const now = Date.now();
  const due = scheduled.filter((p) => p.scheduled_at && new Date(p.scheduled_at).getTime() <= now);
  for (const p of due) {
    await publishPromotion(p, db);
  }
  console.log(`[cron] run ${runId || "manual"}: ${due.length} due promotion(s) processed`);
  return due.length;
}

// Publish ONE promotion to each of its selected platforms. Platforms with a
// live adapter + credentials post for real and store the returned post IDs;
// others are recorded as "pending_connection". Overall status is "posted" if
// anything posted, "failed" if every attempt failed, else "posted" (pending ok).
async function publishPromotion(p, db) {
  db = db || (await getDb());
  const postedAt = nowIso();
  const imageUrl = absoluteUrl(p.image);
  const post_results = {};
  let anyPosted = false, anyFailed = false, anyPending = false;
  for (const pk of (p.platforms || [])) {
    const r = await integrations.publishToPlatform(pk, { imageUrl, message: p.message || p.title || "" });
    post_results[pk] = { ...r, posted_at: postedAt };
    if (r.status === "posted") anyPosted = true;
    else if (r.status === "failed") anyFailed = true;
    else anyPending = true;
    console.log(`[publish] '${p.title}' -> ${pk}: ${r.status}${r.error ? " (" + r.error + ")" : ""}`);
  }
  const status = anyPosted ? "posted" : anyFailed && !anyPending ? "failed" : "posted";
  const doc = { ...p, status, posted_at: postedAt, post_results, updated_at: postedAt };
  await db.collection("promotions").replaceOne({ id: p.id }, { ...doc });
  return doc;
}
r.post("/cron/run-promotions", wrap(async (req, res) => {
  // Cron endpoints must ack 2xx immediately; enqueue/background the actual work.
  const { timingSafeEqual } = require("crypto");
  const secret = process.env.WEBHOOK_CRON_SECRET || "";
  const auth = req.headers.authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  const ok = secret && token &&
    Buffer.from(token).length === Buffer.from(secret).length &&
    timingSafeEqual(Buffer.from(token), Buffer.from(secret));
  if (!ok) return res.status(401).json({ detail: "Unauthorized" });
  const runId = req.headers["x-webhook-id"] || (req.body && req.body.run_id) || uuid();
  res.status(202).json({ accepted: true, run_id: runId });
  setImmediate(() => { processDuePromotions(runId).catch((e) => console.error("[cron] promotions run failed:", e.message)); });
}));

// -------- Admin: live platform integrations (Meta publish/insights + Google) --------
// Which platforms can really publish / report right now (credential-gated).
r.get("/admin/integrations/status", requireAdmin, wrap(async (req, res) => {
  res.json({ platforms: integrations.platformStatus(), public_site_url: PUBLIC_SITE_URL || null });
}));

// Publish a specific promotion NOW (real posting where connected).
r.post("/admin/promotions/:id/publish", requireAdmin, wrap(async (req, res) => {
  const db = await getDb();
  const p = await db.collection("promotions").findOne({ id: req.params.id }, { projection: { _id: 0 } });
  if (!p) return res.status(404).json({ detail: "Promotion not found" });
  const doc = await publishPromotion(p, db);
  res.json(doc);
}));

// Pull live insights for a published promotion's Meta posts into its insights.
r.post("/admin/promotions/:id/refresh-insights", requireAdmin, wrap(async (req, res) => {
  const db = await getDb();
  const p = await db.collection("promotions").findOne({ id: req.params.id }, { projection: { _id: 0 } });
  if (!p) return res.status(404).json({ detail: "Promotion not found" });
  const insights = { ...(p.insights || {}) };
  const results = {};
  for (const [pk, pr] of Object.entries(p.post_results || {})) {
    const postId = pk === "facebook" ? pr.post_id : pk === "instagram" ? pr.media_id : null;
    if (!postId) { results[pk] = { skipped: true }; continue; }
    try {
      const live = await integrations.getMetaInsights(pk, postId);
      insights[pk] = { ...(insights[pk] || {}), reach: live.reach, clicks: live.clicks };
      results[pk] = { ok: true, ...live };
    } catch (e) { results[pk] = { ok: false, error: e.message }; }
  }
  await db.collection("promotions").updateOne({ id: p.id }, { $set: { insights, insights_updated_at: nowIso() } });
  res.json({ insights, results });
}));

// Google Search Console — top queries (clicks/impressions/ctr/avg position).
r.get("/admin/insights/search-console", requireAdmin, wrap(async (req, res) => {
  if (!integrations.googleConfigured()) return res.json({ connected: false, note: "Connect Google to see live search performance." });
  try {
    const days = parseInt(req.query.days || "28", 10);
    const data = await integrations.getSearchConsole({ days });
    res.json({ connected: true, ...data });
  } catch (e) { res.status(e.status || 502).json({ connected: true, error: e.message }); }
}));

// Google Business Profile — listing performance summary.
r.get("/admin/insights/business-profile", requireAdmin, wrap(async (req, res) => {
  if (!integrations.googleConfigured()) return res.json({ connected: false, note: "Connect Google to see Business Profile stats." });
  try {
    const data = await integrations.getBusinessProfile();
    res.json({ connected: true, ...data });
  } catch (e) { res.status(e.status || 502).json({ connected: true, error: e.message }); }
}));

// -------- Admin: AI design assistant --------
r.post("/admin/ai/design", requireAdmin, wrap(async (req, res) => {
  const db = await getDb();
  const content = await db.collection("site_content").findOne({ key: "main" }, { projection: { _id: 0 } });
  const ai = content?.ai || {};
  const prompt = (req.body || {}).prompt || "";
  if (!prompt) return res.status(400).json({ detail: "Prompt required" });
  const allowedFonts = ["Playfair Display", "Crimson Text", "Montserrat", "Figtree", "Fredoka", "Source Code Pro", "Roboto Mono"];
  const sys = `You are a senior brand and UI designer for a luxury real-estate website. Given a design request, output ONLY a compact JSON object (no markdown, no prose) with keys: font_display, font_body, font_scale, gold, bg_dark, bg_light, hero_text.\n- font_display and font_body MUST each be one of: ${allowedFonts.join(", ")}.\n- font_scale is a number between 0.9 and 1.12.\n- gold is the accent colour hex; bg_dark is the dark-mode page background hex; bg_light is the light-mode page background hex; hero_text is a light hex used over hero photos.\n- Use rich, premium shades. Avoid pure #000000 or #FFFFFF and garish primary colours. Ensure strong contrast.\nReturn JSON only.`;
  try {
    const raw = await callLLM([{ role: "system", content: sys }, { role: "user", content: String(prompt).slice(0, 500) }], { provider: ai.provider || "openai", model: ai.model || "gpt-5.4" });
    const match = raw.match(/\{[\s\S]*\}/);
    const theme = JSON.parse(match ? match[0] : raw);
    const clean = {};
    if (allowedFonts.includes(theme.font_display)) clean.font_display = theme.font_display;
    if (allowedFonts.includes(theme.font_body)) clean.font_body = theme.font_body;
    const fsv = parseFloat(theme.font_scale);
    if (!Number.isNaN(fsv)) clean.font_scale = Math.min(1.12, Math.max(0.9, fsv));
    const hex = (v) => (typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v) ? v : null);
    for (const k of ["gold", "bg_dark", "bg_light", "hero_text"]) { const h = hex(theme[k]); if (h) clean[k] = h; }
    res.json({ theme: clean, raw });
  } catch (e) {
    console.error("ai design error", e.message);
    res.status(503).json({ detail: "Could not generate a theme. Please try again." });
  }
}));

// All REST routes live under /api.
app.use("/api", r);

// Serve the built React frontend from the same Node process and fall back to
// index.html for client-side (SPA) routes. The API stays under /api.
// If no build is present yet, expose the API at the root as a safety net.
const FRONTEND_BUILD = process.env.FRONTEND_BUILD_DIR || path.join(__dirname, "..", "frontend", "build");

// Public origin used for canonical/OG URLs in server-rendered social previews.
// Falls back to the production domain so shared links are consistent.
const PUBLIC_ORIGIN = (process.env.PUBLIC_SITE_ORIGIN || "https://www.homelandgroupindia.com").replace(/\/$/, "");
const SITE_NAME = "Homeland Group Mohali";

const escAttr = (s) =>
  String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const absUrl = (u) => {
  if (!u) return `${PUBLIC_ORIGIN}/homeland-logo.webp`;
  if (/^https?:\/\//i.test(u)) return u;
  return `${PUBLIC_ORIGIN}${u.startsWith("/") ? "" : "/"}${u}`;
};

// Inject per-route <title>, description, canonical and OG/Twitter tags into the
// static index.html. Social crawlers (WhatsApp, Facebook, Twitter, LinkedIn) do
// NOT execute JavaScript, so these must be present in the server response.
function injectMeta(html, meta) {
  const title = escAttr(meta.title);
  const desc = escAttr((meta.description || "").replace(/\s+/g, " ").trim().slice(0, 300));
  const url = escAttr(meta.url);
  const img = escAttr(absUrl(meta.image));
  let out = html;

  out = out.replace(/<title>[\s\S]*?<\/title>/i, `<title>${title}</title>`);

  const setMeta = (attr, key, val) => {
    const re = new RegExp(`(<meta\\s+${attr}="${key}"\\s+content=")[\\s\\S]*?(")`, "i");
    if (re.test(out)) out = out.replace(re, `$1${val}$2`);
    else out = out.replace(/<\/head>/i, `    <meta ${attr}="${key}" content="${val}" />\n</head>`);
  };
  setMeta("name", "description", desc);
  if (meta.keywords && meta.keywords.length) setMeta("name", "keywords", escAttr(meta.keywords.join(", ")));
  setMeta("property", "og:title", title);
  setMeta("property", "og:description", desc);
  setMeta("property", "og:url", url);
  setMeta("property", "og:image", img);
  setMeta("name", "twitter:title", title);
  setMeta("name", "twitter:description", desc);
  setMeta("name", "twitter:image", img);

  if (/<link\s+rel="canonical"/i.test(out)) {
    out = out.replace(/(<link\s+rel="canonical"\s+href=")[\s\S]*?(")/i, `$1${url}$2`);
  } else {
    out = out.replace(/<\/head>/i, `    <link rel="canonical" href="${url}" />\n</head>`);
  }
  return out;
}

// ---------- Auto SEO engine ----------
// IndexNow key (served at /<key>.txt). Public by design; override via env.
const INDEXNOW_KEY = (process.env.INDEXNOW_KEY || "a3f1c9e84b7d4f26b0c5e9a71d8246f5").trim();

// Instantly notify participating search engines (Bing, Yandex, Seznam, Naver,
// Yep...) when content changes. Best-effort and never throws.
function pingIndexNow(paths) {
  try {
    const list = (Array.isArray(paths) ? paths : [paths]).filter(Boolean);
    if (!list.length) return;
    const host = PUBLIC_ORIGIN.replace(/^https?:\/\//, "");
    const urlList = list.map((p) => (/^https?:\/\//.test(p) ? p : `${PUBLIC_ORIGIN}${p.startsWith("/") ? "" : "/"}${p}`));
    const body = JSON.stringify({ host, key: INDEXNOW_KEY, keyLocation: `${PUBLIC_ORIGIN}/${INDEXNOW_KEY}.txt`, urlList });
    const https = require("https");
    const req = https.request("https://api.indexnow.org/indexnow", {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(body) },
    }, (resp) => { resp.on("data", () => {}); resp.on("end", () => {}); });
    req.on("error", (e) => console.warn("[indexnow] ping failed:", e.message));
    req.write(body);
    req.end();
    console.log(`[indexnow] submitted ${urlList.length} url(s)`);
  } catch (e) {
    console.warn("[indexnow] error:", e.message);
  }
}

// Static (non-DB) routes that should always be in the sitemap.
const SITEMAP_STATIC = [
  { loc: "/", changefreq: "weekly", priority: "1.0" },
  { loc: "/projects", changefreq: "weekly", priority: "0.9" },
  { loc: "/upcoming", changefreq: "weekly", priority: "0.8" },
  { loc: "/about", changefreq: "monthly", priority: "0.7" },
  { loc: "/vision", changefreq: "monthly", priority: "0.6" },
  { loc: "/locations", changefreq: "monthly", priority: "0.6" },
  { loc: "/compare", changefreq: "monthly", priority: "0.6" },
  { loc: "/rera", changefreq: "monthly", priority: "0.6" },
  { loc: "/brochures", changefreq: "monthly", priority: "0.5" },
  { loc: "/insights", changefreq: "weekly", priority: "0.6" },
  { loc: "/whats-new", changefreq: "weekly", priority: "0.5" },
  { loc: "/contact", changefreq: "yearly", priority: "0.5" },
];

// Build the sitemap live from the database so new projects / posts are indexed
// automatically with no manual edits.
async function buildSitemapXml() {
  const db = await getDb();
  const urls = [...SITEMAP_STATIC];
  try {
    const projects = await db.collection("projects").find({}, { projection: { slug: 1 } }).toArray();
    projects.forEach((p) => p.slug && urls.push({ loc: `/projects/${p.slug}`, changefreq: "weekly", priority: "0.8" }));
  } catch (e) { /* keep static */ }
  try {
    const posts = await db.collection("posts").find({}, { projection: { slug: 1 } }).toArray();
    posts.forEach((p) => p.slug && urls.push({ loc: `/insights/${p.slug}`, changefreq: "monthly", priority: "0.5" }));
  } catch (e) { /* keep static */ }
  const today = new Date().toISOString().slice(0, 10);
  const body = urls
    .map((u) => `  <url><loc>${PUBLIC_ORIGIN}${u.loc}</loc><lastmod>${today}</lastmod><changefreq>${u.changefreq}</changefreq><priority>${u.priority}</priority></url>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.w3.org/2000/schema/sitemap/0.9">\n${body}\n</urlset>\n`
    .replace("http://www.w3.org/2000/schema/sitemap/0.9", "http://www.sitemaps.org/schemas/sitemap/0.9");
}

// WebSite + sitelinks search box. The Organization/RealEstateAgent schema is
// already static in index.html (sitewide), so we only add WebSite here to avoid
// duplicate Organization markup.
function siteJsonLd() {
  return [
    {
      "@context": "https://schema.org",
      "@type": "WebSite",
      name: SITE_NAME,
      url: PUBLIC_ORIGIN + "/",
      potentialAction: {
        "@type": "SearchAction",
        target: `${PUBLIC_ORIGIN}/projects?q={search_term_string}`,
        "query-input": "required name=search_term_string",
      },
    },
  ];
}

// Inject one or more JSON-LD objects into the <head> of the served HTML.
function injectJsonLd(html, objects) {
  const scripts = (objects || [])
    .filter(Boolean)
    .map((o) => `    <script type="application/ld+json">${JSON.stringify(o).replace(/</g, "\\u003c")}</script>`)
    .join("\n");
  if (!scripts) return html;
  return html.replace(/<\/head>/i, `${scripts}\n</head>`);
}

if (fs.existsSync(path.join(FRONTEND_BUILD, "index.html"))) {
  // Dynamic SEO endpoints (registered BEFORE static so they win over any
  // stale files in the build folder).
  app.get("/sitemap.xml", async (req, res) => {
    try {
      const xml = await buildSitemapXml();
      res.set("Content-Type", "application/xml").send(xml);
    } catch (e) {
      res.sendFile(path.join(FRONTEND_BUILD, "sitemap.xml"));
    }
  });
  app.get("/robots.txt", (req, res) => {
    res.type("text/plain").send(
      `User-agent: *\nAllow: /\nDisallow: /admin\n\nSitemap: ${PUBLIC_ORIGIN}/sitemap.xml\n`
    );
  });
  // IndexNow ownership verification key.
  app.get(`/${INDEXNOW_KEY}.txt`, (req, res) => res.type("text/plain").send(INDEXNOW_KEY));

  app.use(express.static(FRONTEND_BUILD, { index: false }));

  let BASE_HTML = null;
  const baseHtml = () => {
    if (BASE_HTML == null) BASE_HTML = fs.readFileSync(path.join(FRONTEND_BUILD, "index.html"), "utf8");
    return BASE_HTML;
  };

  app.get("*", async (req, res, next) => {
    if (req.path.startsWith("/api")) return next();
    try {
      const canonical = `${PUBLIC_ORIGIN}${req.path === "/" ? "/" : req.path}`;
      const projMatch = req.path.match(/^\/projects\/([^/]+)\/?$/);
      const postMatch = req.path.match(/^\/insights\/([^/]+)\/?$/);

      if (projMatch) {
        const db = await getDb();
        const p = await db.collection("projects").findOne({ slug: projMatch[1] });
        if (p) {
          const html = injectMeta(baseHtml(), {
            title: `${p.name} — ${p.location || p.city || "Mohali"} | ${SITE_NAME}`,
            description: p.description || p.tagline,
            url: canonical,
            image: p.hero_image,
          });
          const residence = {
            "@context": "https://schema.org",
            "@type": "Residence",
            name: p.name,
            description: (p.description || p.tagline || "").replace(/\s+/g, " ").trim().slice(0, 300),
            url: canonical,
            image: p.hero_image ? absUrl(p.hero_image) : undefined,
            address: { "@type": "PostalAddress", streetAddress: p.location || undefined, addressLocality: p.city || "Mohali", addressRegion: "Punjab", addressCountry: "IN" },
          };
          const crumbs = {
            "@context": "https://schema.org",
            "@type": "BreadcrumbList",
            itemListElement: [
              { "@type": "ListItem", position: 1, name: "Home", item: `${PUBLIC_ORIGIN}/` },
              { "@type": "ListItem", position: 2, name: "Projects", item: `${PUBLIC_ORIGIN}/projects` },
              { "@type": "ListItem", position: 3, name: p.name, item: canonical },
            ],
          };
          return res.send(injectJsonLd(html, [residence, crumbs]));
        }
      } else if (postMatch) {
        const db = await getDb();
        const post = await db.collection("posts").findOne({ slug: postMatch[1] });
        if (post) {
          const html = injectMeta(baseHtml(), {
            title: post.meta_title ? `${post.meta_title}` : `${post.title} | ${SITE_NAME}`,
            description: post.meta_description || post.excerpt || post.content,
            url: canonical,
            image: post.cover_image,
            keywords: post.keywords,
          });
          const article = {
            "@context": "https://schema.org",
            "@type": "Article",
            headline: post.title,
            description: (post.excerpt || post.content || "").replace(/\s+/g, " ").trim().slice(0, 300),
            image: post.cover_image ? absUrl(post.cover_image) : undefined,
            datePublished: post.date || post.created_at || undefined,
            author: { "@type": "Organization", name: post.author || SITE_NAME },
            publisher: { "@type": "Organization", name: SITE_NAME, logo: { "@type": "ImageObject", url: `${PUBLIC_ORIGIN}/homeland-logo.webp` } },
            mainEntityOfPage: canonical,
          };
          const crumbs = {
            "@context": "https://schema.org",
            "@type": "BreadcrumbList",
            itemListElement: [
              { "@type": "ListItem", position: 1, name: "Home", item: `${PUBLIC_ORIGIN}/` },
              { "@type": "ListItem", position: 2, name: "Insights", item: `${PUBLIC_ORIGIN}/insights` },
              { "@type": "ListItem", position: 3, name: post.title, item: canonical },
            ],
          };
          return res.send(injectJsonLd(html, [article, crumbs]));
        }
      } else if (req.path === "/") {
        return res.send(injectJsonLd(baseHtml(), siteJsonLd()));
      }
    } catch (e) {
      // Fall through to the plain SPA shell if a lookup fails.
      console.error("[og] meta injection failed:", e.message);
    }
    res.sendFile(path.join(FRONTEND_BUILD, "index.html"));
  });
} else {
  app.use("/", r);
}

// Background services (Mongo->MySQL mirror + daily reminder digest). These must
// run whether the app is started directly (node api/index.js / supervisor) OR
// required by a process manager such as Hostinger's Passenger. Node caches the
// module, so this runs exactly once per process.
function startBackgroundServices() {
  // Clear startup banner — makes it obvious in the runtime logs that the REAL
  // Homeland backend booted (vs a silent placeholder), and what it is wired to.
  console.log(
    `[boot] ${BUILD.service} v${BUILD.version} (${BUILD.build}) | node ${process.version} | env=${process.env.NODE_ENV || "development"}`
  );
  console.log(
    `[boot] db=${mysqlDb.dbName()} host=${process.env.MYSQL_HOST || process.env.DB_HOST || "127.0.0.1"} ` +
    `password_set=${!!(process.env.MYSQL_PASSWORD || process.env.DB_PASSWORD)} | ` +
    `frontend_build=${fs.existsSync(FRONTEND_BUILD) ? "present" : "MISSING"} | ` +
    `public_origin=${PUBLIC_ORIGIN}`
  );

  // Mongo -> MySQL mirror (only runs when MONGO_URL is configured; safe no-op otherwise).
  try { sync.start(); } catch (e) { console.error("[sync] not started:", e.message); }

  // Morning site-visit reminders. Runs in-process (works on Hostinger's persistent
  // Node app / PM2 — no external cron needed). Fires daily at 07:00 in REMINDER_TZ.
  try {
    const cron = require("node-cron");
    const tz = process.env.REMINDER_TZ || "Asia/Kolkata";
    cron.schedule("0 7 * * *", async () => {
      try {
        const r = await runVisitReminders();
        if (r.sent) console.log(`[reminders] sent digest for ${r.date}: ${r.count} visit(s) -> ${r.recipient}`);
      } catch (e) {
        console.error("[reminders] failed:", e.message);
      }
    }, { timezone: tz });
    console.log(`[reminders] scheduled daily at 07:00 ${tz}`);
  } catch (e) {
    console.error("[reminders] scheduler not started:", e.message);
  }

  // In-process promotion scheduler — runs on ANY host (incl. Hostinger, which
  // does not fire .emergent/crons.yml). Every 15 min it auto-runs due campaigns.
  try {
    const cron = require("node-cron");
    cron.schedule("*/15 * * * *", async () => {
      try { await processDuePromotions(null); }
      catch (e) { console.error("[promotions] scheduler run failed:", e.message); }
    });
    console.log("[promotions] in-process scheduler active (every 15 min)");
  } catch (e) {
    console.error("[promotions] scheduler not started:", e.message);
  }

  // In-process Instagram -> Social blog importer (hourly). Only does work when
  // Instagram credentials are present; otherwise it is a harmless no-op.
  try {
    const cron = require("node-cron");
    cron.schedule("7 * * * *", async () => {
      if (!integrations.metaInstagramConfigured()) return;
      try { await importInstagramPosts({ limit: 25 }); }
      catch (e) { console.error("[instagram] scheduled import failed:", e.message); }
    });
    console.log("[instagram] auto-import scheduler active (hourly, when connected)");
  } catch (e) {
    console.error("[instagram] scheduler not started:", e.message);
  }
}

startBackgroundServices();

// ---------------------------------------------------------------------------
// Bullet-proof startup: the server must OPEN FOR TRAFFIC no matter how the host
// launches it. The previous `require.main === module` guard meant that when
// Hostinger starts the app via `app.js` (which require()s this file), this
// module was never the "main" module, so app.listen() never ran — the app
// loaded but never listened, and the domain fell back to Hostinger's generic
// placeholder. We now always listen:
//   * Under Phusion Passenger (Hostinger's managed Node)  -> listen('passenger')
//   * Everywhere else (node app.js, node index.js, npm start, PM2, preview)
//     -> bind 0.0.0.0 on PORT (Hostinger/VPS inject PORT; else default 3000).
// A guard prevents a double-listen if the module is ever required twice.
// ---------------------------------------------------------------------------
let _listening = false;
function startListening() {
  if (_listening) return;
  _listening = true;
  try {
    if (typeof PhusionPassenger !== "undefined") {
      app.listen("passenger", () => console.log("[boot] Homeland Node API listening via Phusion Passenger"));
    } else {
      const port = process.env.PORT || 3000;
      app.listen(port, "0.0.0.0", () => console.log(`[boot] Homeland Node API listening on 0.0.0.0:${port}`));
    }
  } catch (e) {
    console.error("[boot] failed to start HTTP listener:", e && e.message);
    _listening = false;
  }
}
startListening();

// Export the app too, so loaders that mount an exported app (some Passenger
// configs, tests) still work.
module.exports = app;
