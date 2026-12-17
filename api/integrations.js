/*
 * Real platform adapters for the promotions scheduler + insights dashboard.
 *
 * Design principles:
 *  - All credentials come from environment variables. Nothing is hardcoded and
 *    no secret is ever logged or returned to the browser.
 *  - Every adapter degrades gracefully: if its credentials are missing,
 *    `configured()` returns false and callers record the target as
 *    "pending_connection" instead of failing.
 *  - Uses Node 20+ global fetch (no extra dependencies, Hostinger-safe).
 *
 * Meta:   publish to a Facebook Page + Instagram Business account, read insights.
 * Google: read-only Search Console performance + Business Profile metrics.
 */

// ---------------------------------------------------------------------------
// Meta (Facebook Pages + Instagram Business) — Graph API
// ---------------------------------------------------------------------------
const META_VERSION = process.env.META_API_VERSION || "v21.0";
const GRAPH = `https://graph.facebook.com/${META_VERSION}`;

const metaFacebookConfigured = () => !!(process.env.META_PAGE_ID && process.env.META_PAGE_ACCESS_TOKEN);
const metaInstagramConfigured = () => !!(process.env.META_IG_USER_ID && process.env.META_PAGE_ACCESS_TOKEN);

async function graphCall(path, { method = "GET", params = {} } = {}) {
  const url = new URL(`${GRAPH}${path}`);
  const opts = { method };
  if (method === "GET") {
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  } else {
    opts.body = new URLSearchParams(params);
  }
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data?.error?.message || `Graph API error ${res.status}`);
    err.status = res.status;
    err.code = data?.error?.code;
    throw err;
  }
  return data;
}

async function publishFacebookPhoto({ imageUrl, message = "" }) {
  if (!/^https:\/\//i.test(imageUrl || "")) {
    const e = new Error("A public HTTPS image URL is required for Facebook publishing");
    e.status = 400; throw e;
  }
  const data = await graphCall(`/${process.env.META_PAGE_ID}/photos`, {
    method: "POST",
    params: { url: imageUrl, caption: message, published: "true", access_token: process.env.META_PAGE_ACCESS_TOKEN },
  });
  return { photoId: data.id, postId: data.post_id || data.id };
}

async function publishInstagram({ imageUrl, caption = "" }) {
  if (!/^https:\/\//i.test(imageUrl || "")) {
    const e = new Error("A public HTTPS image URL is required for Instagram publishing");
    e.status = 400; throw e;
  }
  const igId = process.env.META_IG_USER_ID;
  const token = process.env.META_PAGE_ACCESS_TOKEN;
  const container = await graphCall(`/${igId}/media`, {
    method: "POST", params: { image_url: imageUrl, caption, access_token: token },
  });
  const published = await graphCall(`/${igId}/media_publish`, {
    method: "POST", params: { creation_id: container.id, access_token: token },
  });
  return { containerId: container.id, mediaId: published.id };
}

// Read the connected Instagram Business account's recent media (for auto-import
// into the website's Social feed). Returns [] when IG is not configured.
async function getInstagramMedia({ limit = 25 } = {}) {
  if (!metaInstagramConfigured()) return [];
  const igId = process.env.META_IG_USER_ID;
  const token = process.env.META_PAGE_ACCESS_TOKEN;
  const data = await graphCall(`/${igId}/media`, {
    method: "GET",
    params: {
      fields: "id,caption,media_type,media_url,thumbnail_url,permalink,timestamp",
      limit: String(Math.min(Math.max(limit, 1), 50)),
      access_token: token,
    },
  });
  return (data.data || []).map((m) => ({
    id: m.id,
    caption: m.caption || "",
    media_type: m.media_type,
    image: m.media_type === "VIDEO" ? (m.thumbnail_url || m.media_url) : m.media_url,
    permalink: m.permalink,
    timestamp: m.timestamp,
  }));
}

// Read insights for a published post and normalise to {reach, clicks, raw}.
async function getMetaInsights(platform, postId) {
  const token = process.env.META_PAGE_ACCESS_TOKEN;
  const metric = platform === "facebook"
    ? "post_impressions,post_impressions_unique,post_clicks"
    : "reach,likes,comments,shares,saved,total_interactions";
  const data = await graphCall(`/${postId}/insights`, { method: "GET", params: { metric, access_token: token } });
  const raw = {};
  for (const m of data.data || []) {
    const v = m.values && m.values[0] ? m.values[0].value : null;
    raw[m.name] = typeof v === "object" && v !== null ? v : Number(v) || 0;
  }
  if (platform === "facebook") {
    return { reach: raw.post_impressions_unique || raw.post_impressions || 0, clicks: raw.post_clicks || 0, raw };
  }
  return { reach: raw.reach || 0, clicks: raw.total_interactions || 0, raw };
}

// ---------------------------------------------------------------------------
// Google — Search Console + Business Profile (read-only, OAuth refresh token)
// ---------------------------------------------------------------------------
const googleConfigured = () =>
  !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.GOOGLE_REFRESH_TOKEN);

let _gToken = { value: null, exp: 0 };
async function googleAccessToken() {
  if (_gToken.value && Date.now() < _gToken.exp - 60000) return _gToken.value;
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID,
      client_secret: process.env.GOOGLE_CLIENT_SECRET,
      refresh_token: process.env.GOOGLE_REFRESH_TOKEN,
      grant_type: "refresh_token",
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = new Error(data.error_description || data.error || "Google token refresh failed");
    e.status = res.status; throw e;
  }
  _gToken = { value: data.access_token, exp: Date.now() + (data.expires_in || 3600) * 1000 };
  return _gToken.value;
}

const ymd = (d) => d.toISOString().slice(0, 10);

// Top search queries with clicks / impressions / ctr / average position.
async function getSearchConsole({ days = 28 } = {}) {
  const site = process.env.GSC_SITE_URL;
  if (!site) { const e = new Error("GSC_SITE_URL not set"); e.status = 400; throw e; }
  const token = await googleAccessToken();
  const end = new Date(Date.now() - 2 * 86400000); // reporting lag
  const start = new Date(end.getTime() - (Math.max(1, Math.min(days, 90)) - 1) * 86400000);
  const url = `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(site)}/searchAnalytics/query`;
  const res = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ startDate: ymd(start), endDate: ymd(end), type: "web", dimensions: ["query"], rowLimit: 100 }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(data?.error?.message || "Search Console query failed"); e.status = res.status; throw e; }
  const rows = (data.rows || []).map((r) => ({
    query: (r.keys || [])[0] || "",
    clicks: r.clicks || 0, impressions: r.impressions || 0,
    ctr: r.ctr || 0, position: r.position || 0,
  }));
  const totals = rows.reduce((t, r) => ({ clicks: t.clicks + r.clicks, impressions: t.impressions + r.impressions }), { clicks: 0, impressions: 0 });
  return { site, startDate: ymd(start), endDate: ymd(end), totals, rows };
}

// Business Profile daily metrics, summed over the last ~30 days.
async function getBusinessProfile() {
  const loc = process.env.GBP_LOCATION_NAME; // "locations/{id}"
  if (!loc) { const e = new Error("GBP_LOCATION_NAME not set"); e.status = 400; throw e; }
  const token = await googleAccessToken();
  const end = new Date(Date.now() - 86400000);
  const start = new Date(Date.now() - 30 * 86400000);
  const METRICS = [
    "BUSINESS_IMPRESSIONS_DESKTOP_SEARCH", "BUSINESS_IMPRESSIONS_MOBILE_SEARCH",
    "BUSINESS_IMPRESSIONS_DESKTOP_MAPS", "BUSINESS_IMPRESSIONS_MOBILE_MAPS",
    "CALL_CLICKS", "BUSINESS_DIRECTION_REQUESTS", "WEBSITE_CLICKS",
  ];
  const params = new URLSearchParams();
  for (const m of METRICS) params.append("dailyMetrics", m);
  params.append("dailyRange.start_date.year", start.getFullYear());
  params.append("dailyRange.start_date.month", start.getMonth() + 1);
  params.append("dailyRange.start_date.day", start.getDate());
  params.append("dailyRange.end_date.year", end.getFullYear());
  params.append("dailyRange.end_date.month", end.getMonth() + 1);
  params.append("dailyRange.end_date.day", end.getDate());
  const url = `https://businessprofileperformance.googleapis.com/v1/${loc}:fetchMultiDailyMetricsTimeSeries?${params}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(data?.error?.message || "Business Profile query failed"); e.status = res.status; throw e; }
  const summary = {};
  let impressions = 0;
  for (const series of data.multiDailyMetricTimeSeries || []) {
    for (const ts of series.dailyMetricTimeSeries || []) {
      const metric = ts.dailyMetric;
      const total = (ts.timeSeries?.datedValues || []).reduce((s, d) => s + Number(d.value || 0), 0);
      summary[metric] = (summary[metric] || 0) + total;
      if (metric.startsWith("BUSINESS_IMPRESSIONS")) impressions += total;
    }
  }
  return {
    location: loc,
    startDate: ymd(start),
    endDate: ymd(end),
    summary: {
      impressions,
      calls: summary.CALL_CLICKS || 0,
      directions: summary.BUSINESS_DIRECTION_REQUESTS || 0,
      website_clicks: summary.WEBSITE_CLICKS || 0,
    },
    raw: summary,
  };
}

// Which platforms can really publish / report right now.
function platformStatus() {
  return {
    facebook: { connected: metaFacebookConfigured(), capability: "publish+insights" },
    instagram: { connected: metaInstagramConfigured(), capability: "publish+insights" },
    google_search_console: { connected: googleConfigured() && !!process.env.GSC_SITE_URL, capability: "read" },
    google_business: { connected: googleConfigured() && !!process.env.GBP_LOCATION_NAME, capability: "read" },
    // Not yet wired to a live API — recorded as pending until connected.
    whatsapp: { connected: false, capability: "pending" },
    google_ads: { connected: false, capability: "pending" },
    linkedin: { connected: false, capability: "pending" },
    twitter: { connected: false, capability: "pending" },
    youtube: { connected: false, capability: "pending" },
  };
}

// Publish one promotion to one platform. Returns a per-platform result object.
async function publishToPlatform(platform, { imageUrl, message }) {
  try {
    if (platform === "facebook") {
      if (!metaFacebookConfigured()) return { status: "pending_connection" };
      const r = await publishFacebookPhoto({ imageUrl, message });
      return { status: "posted", post_id: r.postId, photo_id: r.photoId };
    }
    if (platform === "instagram") {
      if (!metaInstagramConfigured()) return { status: "pending_connection" };
      if (!imageUrl) return { status: "failed", error: "Instagram requires an image" };
      const r = await publishInstagram({ imageUrl, caption: message });
      return { status: "posted", media_id: r.mediaId, container_id: r.containerId };
    }
    // Platforms without a live adapter yet.
    return { status: "pending_connection" };
  } catch (e) {
    return { status: "failed", error: e.message, code: e.code || e.status || null };
  }
}

module.exports = {
  META_VERSION,
  metaFacebookConfigured, metaInstagramConfigured,
  publishFacebookPhoto, publishInstagram, getMetaInsights,
  getInstagramMedia,
  googleConfigured, getSearchConsole, getBusinessProfile,
  platformStatus, publishToPlatform,
};
