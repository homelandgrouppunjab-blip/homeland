import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Plus, Pencil, Trash2, Loader2, CalendarClock, BarChart3, Link2, Send, RefreshCw, Search, CheckCircle2, XCircle, Instagram, Users, Target } from "lucide-react";
import { toast } from "sonner";
import {
  adminGetPromotions, adminCreatePromotion, adminUpdatePromotion, adminDeletePromotion,
  adminIntegrationsStatus, adminPublishPromotion, adminRefreshPromotionInsights,
  adminSearchConsole, adminBusinessProfile,
  adminPromotionsLeadsComparison, adminImportInstagram, adminGetProjects,
} from "@/lib/api";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import FileUpload from "@/components/FileUpload";

// Platform catalogue. `connected:false` => real auto-posting / live stats are
// wired in Layer B once this platform's credentials & approval are in place.
const PLATFORMS = [
  { key: "facebook", label: "Facebook" },
  { key: "instagram", label: "Instagram" },
  { key: "whatsapp", label: "WhatsApp" },
  { key: "google_ads", label: "Google Ads" },
  { key: "linkedin", label: "LinkedIn" },
  { key: "twitter", label: "X (Twitter)" },
  { key: "youtube", label: "YouTube" },
];
const PLABEL = PLATFORMS.reduce((m, p) => { m[p.key] = p.label; return m; }, {});
const STATUSES = ["draft", "scheduled", "posted", "failed"];
const STATUS_STYLE = {
  draft: "bg-white/10 text-[color:var(--lux-ivory)]/70",
  scheduled: "bg-[rgba(212,175,55,0.16)] text-gold",
  posted: "bg-emerald-500/15 text-emerald-300",
  failed: "bg-red-500/15 text-red-300",
};
const emptyInsights = () => PLATFORMS.reduce((m, p) => { m[p.key] = { reach: 0, clicks: 0, leads: 0, spend: 0 }; return m; }, {});
const EMPTY = { title: "", message: "", image: "", platforms: [], scheduled_at: "", status: "draft", project: "", lead_goal: "", insights: emptyInsights() };

const cls = "w-full rounded-lg bg-[color:var(--lux-charcoal)] border border-[color:var(--border-hairline)] px-3 py-2.5 text-sm text-ivory placeholder:text-[color:var(--lux-ivory)]/40 focus:outline-none focus:ring-2 focus:ring-[rgba(212,175,55,0.35)]";
const lbl = "text-xs text-platinum mb-1 block";
const fmtDate = (v) => (v ? new Date(v).toLocaleString() : "Not scheduled");

export default function AdminPromotions() {
  const [list, setList] = useState([]);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(EMPTY);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState(null);      // platform connection status
  const [busyId, setBusyId] = useState("");          // card-level action in progress
  const [google, setGoogle] = useState({ sc: null, gbp: null, loading: false });
  const [leadComp, setLeadComp] = useState({ rows: [], summary: null });
  const [projects, setProjects] = useState([]);
  const [importing, setImporting] = useState(false);

  const load = useCallback(() => adminGetPromotions().then(setList).catch(() => toast.error("Failed to load promotions")), []);
  const loadLeadComp = useCallback(() => adminPromotionsLeadsComparison().then(setLeadComp).catch(() => {}), []);
  useEffect(() => { load(); loadLeadComp(); }, [load, loadLeadComp]);
  useEffect(() => { adminIntegrationsStatus().then(setStatus).catch(() => {}); adminGetProjects().then(setProjects).catch(() => {}); }, []);

  const importInstagram = async () => {
    setImporting(true);
    try {
      const r = await adminImportInstagram(25);
      toast.success(`Instagram import: ${r.imported} new, ${r.skipped} already in blog`);
    } catch (e) {
      const msg = e?.response?.data?.detail || "Instagram import failed";
      toast.error(msg);
    } finally { setImporting(false); }
  };

  const loadGoogle = useCallback(() => {
    setGoogle((g) => ({ ...g, loading: true }));
    Promise.all([adminSearchConsole(28).catch(() => null), adminBusinessProfile().catch(() => null)])
      .then(([sc, gbp]) => setGoogle({ sc, gbp, loading: false }))
      .catch(() => setGoogle((g) => ({ ...g, loading: false })));
  }, []);
  useEffect(() => { loadGoogle(); }, [loadGoogle]);

  const isConnected = (key) => !!(status && status.platforms && status.platforms[key] && status.platforms[key].connected);

  const publishNow = async (p) => {
    setBusyId(p.id);
    try {
      const doc = await adminPublishPromotion(p.id);
      const results = doc.post_results || {};
      const posted = Object.values(results).filter((r) => r.status === "posted").length;
      const pending = Object.values(results).filter((r) => r.status === "pending_connection").length;
      const failed = Object.values(results).filter((r) => r.status === "failed").length;
      toast.success(`Published: ${posted} live, ${pending} pending, ${failed} failed`);
      load();
    } catch { toast.error("Publish failed"); } finally { setBusyId(""); }
  };
  const refreshInsights = async (p) => {
    setBusyId(p.id);
    try { await adminRefreshPromotionInsights(p.id); toast.success("Insights refreshed from live platforms"); load(); }
    catch { toast.error("Could not refresh insights"); } finally { setBusyId(""); }
  };

  const openCreate = () => { setEditing(null); setForm({ ...EMPTY, insights: emptyInsights() }); setOpen(true); };
  const openEdit = (p) => { setEditing(p); setForm({ ...EMPTY, ...p, insights: { ...emptyInsights(), ...(p.insights || {}) } }); setOpen(true); };
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const togglePlatform = (key) => setForm((f) => ({ ...f, platforms: f.platforms.includes(key) ? f.platforms.filter((x) => x !== key) : [...f.platforms, key] }));
  const setInsight = (pk, field, v) => setForm((f) => ({ ...f, insights: { ...f.insights, [pk]: { ...f.insights[pk], [field]: Number(v) || 0 } } }));

  const save = async () => {
    if (!form.title) { toast.error("Campaign title is required"); return; }
    if (form.platforms.length === 0) { toast.error("Pick at least one platform"); return; }
    setSaving(true);
    try {
      if (editing) { await adminUpdatePromotion(editing.id, form); toast.success("Campaign saved"); }
      else { await adminCreatePromotion(form); toast.success("Campaign created"); }
      setOpen(false); load();
    } catch { toast.error("Save failed"); } finally { setSaving(false); }
  };
  const del = async (id) => { try { await adminDeletePromotion(id); toast.success("Deleted"); load(); } catch { toast.error("Delete failed"); } };

  // Aggregate insights per platform across all campaigns for the comparison view.
  const comparison = useMemo(() => {
    const totals = PLATFORMS.map((p) => ({ ...p, reach: 0, clicks: 0, leads: 0, spend: 0, campaigns: 0 }));
    const byKey = totals.reduce((m, t) => { m[t.key] = t; return m; }, {});
    for (const c of list) {
      for (const pk of c.platforms || []) {
        const t = byKey[pk]; if (!t) continue;
        t.campaigns += 1;
        const ins = (c.insights && c.insights[pk]) || {};
        t.reach += Number(ins.reach) || 0; t.clicks += Number(ins.clicks) || 0;
        t.leads += Number(ins.leads) || 0; t.spend += Number(ins.spend) || 0;
      }
    }
    return totals;
  }, [list]);
  const maxReach = Math.max(1, ...comparison.map((c) => c.reach));

  return (
    <div data-testid="admin-promotions">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="font-display text-3xl text-ivory">Promotions</h1>
          <p className="text-sm text-[color:var(--lux-ivory)]/60 mt-1">Schedule multi-platform campaigns and compare how each channel performs.</p>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={importInstagram} disabled={importing} data-testid="promo-import-instagram" title="Import latest Instagram posts into the Social blog" className="inline-flex items-center gap-2 rounded-xl bg-white/5 px-4 py-2.5 text-sm font-semibold text-ivory hover:text-gold disabled:opacity-60">{importing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Instagram className="h-4 w-4" />} Import Instagram</button>
          <button onClick={openCreate} data-testid="admin-promo-create" className="inline-flex items-center gap-2 rounded-xl border gold-line bg-[rgba(212,175,55,0.08)] px-4 py-2.5 text-sm font-semibold text-gold hover:bg-[rgba(212,175,55,0.16)]"><Plus className="h-4 w-4" /> New Campaign</button>
        </div>
      </div>

      {/* Live connection status */}
      <div className="mt-5 rounded-xl border border-[color:var(--border-hairline)] bg-[rgba(212,175,55,0.05)] px-4 py-3" data-testid="promo-connections">
        <div className="flex items-start gap-2 text-xs text-[color:var(--lux-ivory)]/65">
          <Link2 className="h-4 w-4 text-gold shrink-0 mt-0.5" />
          <span>Connected platforms publish for real and pull live insights. Platforms still pending show your manually-entered numbers until their business account is connected.</span>
        </div>
        <div className="mt-3 flex flex-wrap gap-2" data-testid="promo-connection-badges">
          {PLATFORMS.map((p) => {
            const on = isConnected(p.key);
            return (
              <span key={p.key} className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium ${on ? "bg-emerald-500/15 text-emerald-300" : "bg-white/5 text-[color:var(--lux-ivory)]/55"}`} data-testid={`conn-${p.key}`}>
                {on ? <CheckCircle2 className="h-3 w-3" /> : <XCircle className="h-3 w-3" />} {p.label}
              </span>
            );
          })}
        </div>
      </div>

      {/* Google SEO & Business Profile (live, read-only) */}
      <section className="mt-8" data-testid="google-insights">
        <div className="flex items-center justify-between gap-2 mb-4">
          <div className="flex items-center gap-2"><Search className="h-5 w-5 text-gold" /><h2 className="font-display text-xl text-ivory">Google SEO &amp; Business Profile</h2></div>
          <button onClick={loadGoogle} data-testid="google-refresh" className="inline-flex items-center gap-1.5 rounded-lg bg-white/5 px-3 py-1.5 text-xs text-ivory hover:text-gold">{google.loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} Refresh</button>
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="rounded-2xl bg-glass hairline p-5">
            <div className="text-ivory font-semibold text-sm mb-3">Search performance (last 28 days)</div>
            {google.sc && google.sc.connected ? (
              <div>
                <div className="grid grid-cols-2 gap-3 mb-4">
                  <Metric label="Clicks" value={google.sc.totals?.clicks || 0} />
                  <Metric label="Impressions" value={google.sc.totals?.impressions || 0} />
                </div>
                <div className="text-[11px] uppercase tracking-wider text-[color:var(--lux-ivory)]/45 mb-2">Top queries</div>
                <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                  {(google.sc.rows || []).slice(0, 10).map((row) => (
                    <div key={row.query} className="flex items-center justify-between gap-3 text-xs">
                      <span className="text-[color:var(--lux-ivory)]/80 truncate">{row.query}</span>
                      <span className="shrink-0 text-[color:var(--lux-ivory)]/50">{row.clicks} clk · pos {row.position.toFixed(1)}</span>
                    </div>
                  ))}
                  {(google.sc.rows || []).length === 0 && <div className="text-xs text-[color:var(--lux-ivory)]/50">No query data yet for this period.</div>}
                </div>
              </div>
            ) : (
              <p className="text-xs text-[color:var(--lux-ivory)]/55">{google.sc?.error ? `Error: ${google.sc.error}` : "Connect Google Search Console to see live clicks, impressions and average position for the queries your site ranks for."}</p>
            )}
          </div>
          <div className="rounded-2xl bg-glass hairline p-5">
            <div className="text-ivory font-semibold text-sm mb-3">Business Profile (last 30 days)</div>
            {google.gbp && google.gbp.connected ? (
              <div className="grid grid-cols-2 gap-3">
                <Metric label="Profile views" value={google.gbp.summary?.impressions || 0} />
                <Metric label="Calls" value={google.gbp.summary?.calls || 0} />
                <Metric label="Directions" value={google.gbp.summary?.directions || 0} />
                <Metric label="Website clicks" value={google.gbp.summary?.website_clicks || 0} />
              </div>
            ) : (
              <p className="text-xs text-[color:var(--lux-ivory)]/55">{google.gbp?.error ? `Error: ${google.gbp.error}` : "Connect Google Business Profile to see profile views, calls, direction requests and website clicks for your listing."}</p>
            )}
            <p className="mt-3 text-[11px] text-[color:var(--lux-ivory)]/40">Note: Google's official APIs report performance for queries you already rank for — they can't track an arbitrary keyword's position. True keyword rank tracking needs a separate SEO data provider.</p>
          </div>
        </div>
      </section>

      {/* Comparison dashboard */}
      <section className="mt-8">
        <div className="flex items-center gap-2 mb-4"><BarChart3 className="h-5 w-5 text-gold" /><h2 className="font-display text-xl text-ivory">Platform comparison</h2></div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4" data-testid="promo-comparison">
          {comparison.map((c) => (
            <div key={c.key} className="rounded-2xl bg-glass hairline p-5">
              <div className="flex items-center justify-between">
                <span className="text-ivory font-semibold text-sm">{c.label}</span>
                <span className="text-[11px] text-[color:var(--lux-ivory)]/45">{c.campaigns} campaign{c.campaigns === 1 ? "" : "s"}</span>
              </div>
              <div className="mt-3 h-2 rounded-full bg-white/5 overflow-hidden"><div className="h-full rounded-full bg-gold" style={{ width: `${Math.round((c.reach / maxReach) * 100)}%` }} /></div>
              <div className="mt-4 grid grid-cols-4 gap-2 text-center">
                <Metric label="Reach" value={c.reach} />
                <Metric label="Clicks" value={c.clicks} />
                <Metric label="Leads" value={c.leads} />
                <Metric label="Spend" value={c.spend} prefix={"\u20B9"} />
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Lead generation comparison — campaign vs real enquiries */}
      <section className="mt-8" data-testid="lead-comparison">
        <div className="flex items-center justify-between gap-2 mb-4">
          <div className="flex items-center gap-2"><Users className="h-5 w-5 text-gold" /><h2 className="font-display text-xl text-ivory">Promotion vs lead generation</h2></div>
          <button onClick={loadLeadComp} data-testid="leadcomp-refresh" className="inline-flex items-center gap-1.5 rounded-lg bg-white/5 px-3 py-1.5 text-xs text-ivory hover:text-gold"><RefreshCw className="h-3.5 w-3.5" /> Refresh</button>
        </div>
        {leadComp.summary && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
            <Metric label="Total reach" value={leadComp.summary.reach} />
            <Metric label="Total clicks" value={leadComp.summary.clicks} />
            <Metric label="Total leads" value={leadComp.summary.leads} />
            <Metric label="Total spend" value={leadComp.summary.spend} prefix={"\u20B9"} />
          </div>
        )}
        <div className="rounded-2xl bg-glass hairline overflow-x-auto">
          <table className="w-full text-sm min-w-[640px]">
            <thead>
              <tr className="text-left text-[11px] uppercase tracking-wider text-[color:var(--lux-ivory)]/45 border-b border-[color:var(--border-hairline)]">
                <th className="p-3">Campaign</th><th className="p-3">Project</th><th className="p-3 text-right">Reach</th><th className="p-3 text-right">Clicks</th><th className="p-3 text-right">Leads</th><th className="p-3 text-right">Conv. %</th><th className="p-3 text-right">Cost / lead</th>
              </tr>
            </thead>
            <tbody>
              {leadComp.rows.length === 0 && (
                <tr><td colSpan={7} className="p-6 text-center text-[color:var(--lux-ivory)]/50">No campaigns yet. Create a campaign and attribute it to a project to track lead generation.</td></tr>
              )}
              {leadComp.rows.map((r) => (
                <tr key={r.id} className="border-b border-[color:var(--border-hairline)]/50" data-testid={`leadcomp-row-${r.id}`}>
                  <td className="p-3 text-ivory font-medium">{r.title}{r.lead_goal ? <span className="ml-2 text-[10px] text-[color:var(--lux-ivory)]/40 inline-flex items-center gap-0.5"><Target className="h-3 w-3" />{r.leads}/{r.lead_goal}</span> : null}</td>
                  <td className="p-3 text-[color:var(--lux-ivory)]/70">{r.project || "—"}</td>
                  <td className="p-3 text-right text-[color:var(--lux-ivory)]/80">{r.reach.toLocaleString()}</td>
                  <td className="p-3 text-right text-[color:var(--lux-ivory)]/80">{r.clicks.toLocaleString()}</td>
                  <td className="p-3 text-right text-gold font-semibold">{r.leads}</td>
                  <td className="p-3 text-right text-[color:var(--lux-ivory)]/80">{r.conversion_rate != null ? `${r.conversion_rate}%` : "—"}</td>
                  <td className="p-3 text-right text-[color:var(--lux-ivory)]/80">{r.cost_per_lead != null ? `\u20B9${r.cost_per_lead.toLocaleString()}` : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-[11px] text-[color:var(--lux-ivory)]/40">Leads are attributed to a campaign by project within its active window. Tie a campaign to a project below for precise tracking.</p>
      </section>

      {/* Campaign list */}
      <section className="mt-10">
        <div className="flex items-center gap-2 mb-4"><CalendarClock className="h-5 w-5 text-gold" /><h2 className="font-display text-xl text-ivory">Scheduled campaigns</h2></div>
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-5">
          {list.map((p) => (
            <div key={p.id} className="rounded-2xl bg-glass hairline overflow-hidden flex flex-col" data-testid={`promo-card-${p.id}`}>
              {p.image && <div className="aspect-[16/10] overflow-hidden bg-[color:var(--lux-graphite)]"><img src={p.image} alt={p.title} className="h-full w-full object-cover" /></div>}
              <div className="p-4 flex flex-col flex-1">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-ivory font-semibold text-sm leading-snug">{p.title}</div>
                  <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] uppercase tracking-wider ${STATUS_STYLE[p.status] || STATUS_STYLE.draft}`}>{p.status}</span>
                </div>
                <div className="text-xs text-[color:var(--lux-ivory)]/45 mt-1 flex items-center gap-1"><CalendarClock className="h-3 w-3" /> {fmtDate(p.scheduled_at)}</div>
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {(p.platforms || []).map((pk) => <span key={pk} className="rounded-full bg-white/5 text-[color:var(--lux-ivory)]/70 text-[10px] px-2 py-0.5">{PLABEL[pk] || pk}</span>)}
                </div>
                {p.message && <p className="mt-3 text-xs text-[color:var(--lux-ivory)]/55 line-clamp-2">{p.message}</p>}
                <div className="flex gap-2 mt-4 pt-3 border-t border-[color:var(--border-hairline)]">
                  <button onClick={() => publishNow(p)} disabled={busyId === p.id} data-testid={`promo-publish-${p.id}`} title="Publish now" className="inline-flex items-center gap-1.5 rounded-lg bg-[rgba(212,175,55,0.1)] px-2.5 h-8 text-xs font-medium text-gold hover:bg-[rgba(212,175,55,0.2)] disabled:opacity-50">{busyId === p.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />} Publish</button>
                  <button onClick={() => refreshInsights(p)} disabled={busyId === p.id} data-testid={`promo-insights-${p.id}`} title="Refresh live insights" className="h-8 w-8 grid place-items-center rounded-lg bg-white/5 text-ivory hover:text-gold disabled:opacity-50"><RefreshCw className="h-4 w-4" /></button>
                  <div className="flex-1" />
                  <button onClick={() => openEdit(p)} data-testid={`promo-edit-${p.id}`} className="h-8 w-8 grid place-items-center rounded-lg bg-white/5 text-ivory hover:text-gold"><Pencil className="h-4 w-4" /></button>
                  <button onClick={() => del(p.id)} data-testid={`promo-delete-${p.id}`} className="h-8 w-8 grid place-items-center rounded-lg bg-white/5 text-ivory hover:text-destructive"><Trash2 className="h-4 w-4" /></button>
                </div>
              </div>
            </div>
          ))}
          {list.length === 0 && <div className="col-span-full text-center py-16 text-[color:var(--lux-ivory)]/50">No campaigns yet. Create your first campaign to schedule and compare.</div>}
        </div>
      </section>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto bg-[color:var(--lux-charcoal)] border-[color:var(--border-hairline)] text-ivory">
          <DialogHeader><DialogTitle className="font-display text-2xl">{editing ? "Edit Campaign" : "New Campaign"}</DialogTitle></DialogHeader>
          <div className="space-y-4 mt-2">
            <div><label className={lbl}>Campaign title *</label><input className={cls} value={form.title} onChange={(e) => set("title", e.target.value)} data-testid="promo-title" placeholder="e.g. Homeland Regalia launch offer" /></div>
            <div><label className={lbl}>Promotion message</label><textarea rows={3} className={cls} value={form.message} onChange={(e) => set("message", e.target.value)} data-testid="promo-message" placeholder="The text that will be posted / promoted" /></div>
            <FileUpload label="Creative image (upload or URL)" value={form.image} onChange={(v) => set("image", v)} testid="promo-image" />
            <div className="grid sm:grid-cols-2 gap-4">
              <div><label className={lbl}>Schedule date & time</label><input type="datetime-local" className={cls} value={form.scheduled_at} onChange={(e) => set("scheduled_at", e.target.value)} data-testid="promo-schedule" /></div>
              <div>
                <label className={lbl}>Status</label>
                <Select value={form.status} onValueChange={(v) => set("status", v)}>
                  <SelectTrigger className={cls} data-testid="promo-status"><SelectValue /></SelectTrigger>
                  <SelectContent className="bg-[color:var(--lux-charcoal)] border-[color:var(--border-hairline)] text-ivory">{STATUSES.map((s) => <SelectItem key={s} value={s} className="capitalize">{s}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            </div>
            <div className="grid sm:grid-cols-2 gap-4">
              <div>
                <label className={lbl}>Attribute to project (for lead tracking)</label>
                <Select value={form.project || "none"} onValueChange={(v) => set("project", v === "none" ? "" : v)}>
                  <SelectTrigger className={cls} data-testid="promo-project"><SelectValue placeholder="No specific project" /></SelectTrigger>
                  <SelectContent className="bg-[color:var(--lux-charcoal)] border-[color:var(--border-hairline)] text-ivory max-h-60">
                    <SelectItem value="none">No specific project</SelectItem>
                    {projects.map((p) => <SelectItem key={p.id} value={p.name}>{p.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div><label className={lbl}>Lead goal (optional)</label><input type="number" className={cls} value={form.lead_goal} onChange={(e) => set("lead_goal", e.target.value)} data-testid="promo-leadgoal" placeholder="e.g. 50" /></div>
            </div>
            <div>
              <label className={lbl}>Platforms *</label>
              <div className="flex flex-wrap gap-2" data-testid="promo-platforms">
                {PLATFORMS.map((p) => {
                  const on = form.platforms.includes(p.key);
                  return (
                    <button type="button" key={p.key} onClick={() => togglePlatform(p.key)} data-testid={`promo-platform-${p.key}`}
                      className={`rounded-full px-3 py-1.5 text-xs font-medium border transition-colors ${on ? "bg-gold text-[color:var(--lux-obsidian)] border-[color:var(--border-gold)]" : "bg-white/5 text-[color:var(--lux-ivory)]/70 border-[color:var(--border-hairline)] hover:text-gold"}`}>
                      {p.label}
                    </button>
                  );
                })}
              </div>
            </div>
            {form.platforms.length > 0 && (
              <div>
                <label className={lbl}>Insights per platform (reach / clicks / leads / spend)</label>
                <div className="space-y-2">
                  {form.platforms.map((pk) => (
                    <div key={pk} className="grid grid-cols-5 items-center gap-2">
                      <span className="text-xs text-ivory">{PLABEL[pk]}</span>
                      {["reach", "clicks", "leads", "spend"].map((field) => (
                        <input key={field} type="number" min="0" className={cls} placeholder={field}
                          value={form.insights[pk]?.[field] ?? 0}
                          onChange={(e) => setInsight(pk, field, e.target.value)}
                          data-testid={`promo-insight-${pk}-${field}`} />
                      ))}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
          <div className="flex justify-end gap-3 mt-6">
            <button onClick={() => setOpen(false)} className="rounded-xl bg-white/5 px-5 py-2.5 text-sm text-ivory">Cancel</button>
            <button onClick={save} disabled={saving} data-testid="promo-save" className="inline-flex items-center gap-2 rounded-xl border gold-line bg-[rgba(212,175,55,0.08)] px-5 py-2.5 text-sm font-semibold text-gold hover:bg-[rgba(212,175,55,0.16)] disabled:opacity-60">{saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null} Save Campaign</button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

const Metric = ({ label, value, prefix = "" }) => (
  <div className="rounded-lg bg-white/5 py-2">
    <div className="text-sm font-semibold text-ivory">{prefix}{Number(value).toLocaleString()}</div>
    <div className="text-[10px] uppercase tracking-wider text-[color:var(--lux-ivory)]/45">{label}</div>
  </div>
);
