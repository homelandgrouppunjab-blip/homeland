import React, { useCallback, useEffect, useState } from "react";
import { Plus, Pencil, Trash2, Loader2, Eye, EyeOff, Sparkles } from "lucide-react";
import { toast } from "sonner";
import {
  adminGetBuildHistory,
  adminCreateBuildEntry,
  adminUpdateBuildEntry,
  adminDeleteBuildEntry,
} from "@/lib/api";
import { CATEGORIES } from "@/data/buildHistory";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const CLABEL = CATEGORIES.reduce((m, c) => { m[c.key] = c.label; return m; }, {});
const EMPTY = { title: "", desc: "", category: "projects", date: "", stage: "", published: true, order: "" };

const cls = "w-full rounded-lg bg-[color:var(--lux-charcoal)] border border-[color:var(--border-hairline)] px-3 py-2.5 text-sm text-ivory placeholder:text-[color:var(--lux-ivory)]/40 focus:outline-none focus:ring-2 focus:ring-[rgba(212,175,55,0.35)]";
const lbl = "text-xs text-platinum mb-1 block";

export default function AdminBuildHistory() {
  const [list, setList] = useState([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(EMPTY);
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    return adminGetBuildHistory()
      .then(setList)
      .catch(() => toast.error("Failed to load build history"))
      .finally(() => setLoading(false));
  }, []);
  useEffect(() => { load(); }, [load]);

  const openCreate = () => { setEditing(null); setForm({ ...EMPTY }); setOpen(true); };
  const openEdit = (e) => { setEditing(e); setForm({ ...EMPTY, ...e, order: e.order ?? "" }); setOpen(true); };
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  const save = async () => {
    if (!form.title.trim()) { toast.error("Title is required"); return; }
    setSaving(true);
    try {
      const payload = { ...form, order: form.order === "" ? undefined : Number(form.order) };
      if (editing) { await adminUpdateBuildEntry(editing.id, payload); toast.success("Entry saved"); }
      else { await adminCreateBuildEntry(payload); toast.success("Entry added"); }
      setOpen(false); load();
    } catch { toast.error("Save failed"); } finally { setSaving(false); }
  };

  const togglePublished = async (e) => {
    try { await adminUpdateBuildEntry(e.id, { ...e, published: !e.published }); load(); }
    catch { toast.error("Could not update visibility"); }
  };

  const del = async (id) => {
    if (!window.confirm("Delete this entry? This cannot be undone.")) return;
    try { await adminDeleteBuildEntry(id); toast.success("Deleted"); load(); }
    catch { toast.error("Delete failed"); }
  };

  return (
    <div data-testid="admin-build-history">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="font-display text-3xl text-ivory">What's New</h1>
          <p className="text-sm text-[color:var(--lux-ivory)]/60 mt-1">Post updates to the public build log without touching code. Newest entries appear first.</p>
        </div>
        <button onClick={openCreate} data-testid="bh-create" className="inline-flex items-center gap-2 rounded-xl border gold-line bg-[rgba(212,175,55,0.08)] px-4 py-2.5 text-sm font-semibold text-gold hover:bg-[rgba(212,175,55,0.16)]"><Plus className="h-4 w-4" /> New Entry</button>
      </div>

      <div className="mt-5 rounded-xl border border-[color:var(--border-hairline)] bg-[rgba(212,175,55,0.05)] px-4 py-3 text-xs text-[color:var(--lux-ivory)]/65 flex items-start gap-2">
        <Sparkles className="h-4 w-4 text-gold shrink-0 mt-0.5" />
        <span>These entries power the public <span className="text-gold">/whats-new</span> page. Unpublished entries stay hidden from visitors. Use a higher “order” number to pin an entry nearer the top.</span>
      </div>

      <section className="mt-8 space-y-3" data-testid="bh-list">
        {loading && (
          <div className="flex items-center gap-2 text-[color:var(--lux-ivory)]/60 text-sm py-10"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</div>
        )}
        {!loading && list.length === 0 && (
          <div className="text-center py-16 text-[color:var(--lux-ivory)]/50">No entries yet. Add your first update.</div>
        )}
        {!loading && list.map((e) => (
          <div key={e.id} className={`rounded-2xl bg-glass hairline p-5 flex items-start gap-4 ${e.published ? "" : "opacity-60"}`} data-testid={`bh-row-${e.id}`}>
            <div className="flex-1 min-w-0">
              <div className="flex flex-wrap items-center gap-3 mb-1.5">
                <span className="inline-flex items-center rounded-full border border-[color:var(--border-gold)] px-2.5 py-0.5 text-[10px] font-medium uppercase tracking-wider text-gold">{CLABEL[e.category] || e.category}</span>
                <span className="text-[11px] text-[color:var(--lux-ivory)]/50">{e.date}{e.stage ? ` \u00B7 ${e.stage}` : ""}</span>
                <span className="text-[11px] text-[color:var(--lux-ivory)]/35">order {e.order ?? 0}</span>
                {!e.published && <span className="text-[10px] uppercase tracking-wider rounded-full bg-white/10 px-2 py-0.5 text-[color:var(--lux-ivory)]/60">Hidden</span>}
              </div>
              <h3 className="font-display text-lg text-ivory leading-snug truncate">{e.title}</h3>
              <p className="mt-1.5 text-sm text-[color:var(--lux-ivory)]/65 line-clamp-2">{e.desc}</p>
            </div>
            <div className="flex flex-col gap-2 shrink-0">
              <button onClick={() => togglePublished(e)} data-testid={`bh-toggle-${e.id}`} title={e.published ? "Hide from site" : "Publish to site"} className="h-8 w-8 grid place-items-center rounded-lg bg-white/5 text-ivory hover:text-gold">
                {e.published ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
              </button>
              <button onClick={() => openEdit(e)} data-testid={`bh-edit-${e.id}`} className="h-8 w-8 grid place-items-center rounded-lg bg-white/5 text-ivory hover:text-gold"><Pencil className="h-4 w-4" /></button>
              <button onClick={() => del(e.id)} data-testid={`bh-delete-${e.id}`} className="h-8 w-8 grid place-items-center rounded-lg bg-white/5 text-ivory hover:text-destructive"><Trash2 className="h-4 w-4" /></button>
            </div>
          </div>
        ))}
      </section>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto bg-[color:var(--lux-charcoal)] border-[color:var(--border-hairline)] text-ivory">
          <DialogHeader><DialogTitle className="font-display text-2xl">{editing ? "Edit Entry" : "New Entry"}</DialogTitle></DialogHeader>
          <div className="space-y-4 mt-2">
            <div><label className={lbl}>Title *</label><input className={cls} value={form.title} onChange={(e) => set("title", e.target.value)} data-testid="bh-title" placeholder="e.g. New virtual tours added" /></div>
            <div><label className={lbl}>Description</label><textarea rows={4} className={cls} value={form.desc} onChange={(e) => set("desc", e.target.value)} data-testid="bh-desc" placeholder="A short, friendly explanation visitors will read." /></div>
            <div className="grid sm:grid-cols-2 gap-4">
              <div>
                <label className={lbl}>Category</label>
                <Select value={form.category} onValueChange={(v) => set("category", v)}>
                  <SelectTrigger className={cls} data-testid="bh-category"><SelectValue /></SelectTrigger>
                  <SelectContent className="bg-[color:var(--lux-charcoal)] border-[color:var(--border-hairline)] text-ivory">{CATEGORIES.map((c) => <SelectItem key={c.key} value={c.key}>{c.label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div><label className={lbl}>Date label</label><input className={cls} value={form.date} onChange={(e) => set("date", e.target.value)} data-testid="bh-date" placeholder="e.g. November 2026" /></div>
            </div>
            <div className="grid sm:grid-cols-2 gap-4">
              <div><label className={lbl}>Stage (optional)</label><input className={cls} value={form.stage} onChange={(e) => set("stage", e.target.value)} data-testid="bh-stage" placeholder="e.g. Launch, Polish" /></div>
              <div><label className={lbl}>Order (higher = top)</label><input type="number" className={cls} value={form.order} onChange={(e) => set("order", e.target.value)} data-testid="bh-order" placeholder="auto" /></div>
            </div>
            <label className="flex items-center gap-2 text-sm text-ivory cursor-pointer select-none">
              <input type="checkbox" checked={form.published} onChange={(e) => set("published", e.target.checked)} data-testid="bh-published" className="h-4 w-4 accent-[color:var(--lux-gold)]" />
              Published (visible on the public What's New page)
            </label>
          </div>
          <div className="flex justify-end gap-3 mt-6">
            <button onClick={() => setOpen(false)} className="rounded-xl bg-white/5 px-5 py-2.5 text-sm text-ivory">Cancel</button>
            <button onClick={save} disabled={saving} data-testid="bh-save" className="inline-flex items-center gap-2 rounded-xl border gold-line bg-[rgba(212,175,55,0.08)] px-5 py-2.5 text-sm font-semibold text-gold hover:bg-[rgba(212,175,55,0.16)] disabled:opacity-60">{saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null} Save Entry</button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
