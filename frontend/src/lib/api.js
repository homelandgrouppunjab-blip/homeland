import axios from "axios";

// Same-origin by default (the Node API serves the site under /api on Hostinger).
// If REACT_APP_BACKEND_URL is set (e.g. Emergent preview), it is used as the base.
const BACKEND_URL = process.env.REACT_APP_BACKEND_URL || "";
export const API = `${BACKEND_URL}/api`;

// withCredentials: admin + customer sessions use secure httpOnly cookies, so the
// browser must send cookies with every request (no token in localStorage).
const client = axios.create({ baseURL: API, withCredentials: true });

// ---- Public ----
export const getProjects = (params = {}) => client.get("/projects", { params }).then((r) => r.data);
export const getProject = (slug) => client.get(`/projects/${slug}`).then((r) => r.data);
export const getContent = () => client.get("/content").then((r) => r.data);
export const getTeam = () => client.get("/team").then((r) => r.data);
export const getFaqs = () => client.get("/faqs").then((r) => r.data);
export const getRera = () => client.get("/rera").then((r) => r.data);
export const getBrochures = () => client.get("/brochures").then((r) => r.data);
export const createLead = (payload) => client.post("/leads", payload).then((r) => r.data);
export const createSiteVisit = (payload) => client.post("/site-visits", payload).then((r) => r.data);
export const getPosts = (category) => client.get("/posts", { params: category ? { category } : {} }).then((r) => r.data);
export const getPost = (slug) => client.get(`/posts/${slug}`).then((r) => r.data);
export const getUpdates = () => client.get("/updates").then((r) => r.data);
export const sendChat = (messages) => client.post("/chat", { messages }).then((r) => r.data);
export const authSession = (sessionId) => client.post("/auth/session", {}, { headers: { "X-Session-ID": sessionId }, withCredentials: true }).then((r) => r.data);
export const authMe = () => client.get("/auth/me", { withCredentials: true }).then((r) => r.data);
export const authLogout = () => client.post("/auth/logout", {}, { withCredentials: true }).then((r) => r.data);

// ---- Member area ----
export const getFavoriteSlugs = () => client.get("/me/favorites", { withCredentials: true }).then((r) => r.data.slugs || []);
export const getFavoriteProjects = () => client.get("/me/favorites/projects", { withCredentials: true }).then((r) => r.data);
export const addFavorite = (slug) => client.post("/me/favorites", { slug }, { withCredentials: true }).then((r) => r.data.slugs || []);
export const removeFavorite = (slug) => client.delete(`/me/favorites/${slug}`, { withCredentials: true }).then((r) => r.data.slugs || []);
export const getMyInquiries = () => client.get("/me/inquiries", { withCredentials: true }).then((r) => r.data);

// ---- Admin ----
export const adminLogin = (payload) => client.post("/admin/login", payload).then((r) => r.data);
export const adminLogout = () => client.post("/admin/logout").then((r) => r.data);
export const adminMe = () => client.get("/admin/me").then((r) => r.data);
export const adminStats = () => client.get("/admin/stats").then((r) => r.data);
export const adminGetProjects = () => client.get("/admin/projects").then((r) => r.data);
export const adminCreateProject = (p) => client.post("/admin/projects", p).then((r) => r.data);
export const adminUpdateProject = (id, p) => client.put(`/admin/projects/${id}`, p).then((r) => r.data);
export const adminDeleteProject = (id) => client.delete(`/admin/projects/${id}`).then((r) => r.data);
export const adminGetLeads = () => client.get("/admin/leads").then((r) => r.data);
export const adminUpdateLead = (id, status) => client.put(`/admin/leads/${id}`, { status }).then((r) => r.data);
export const adminDeleteLead = (id) => client.delete(`/admin/leads/${id}`).then((r) => r.data);
export const adminGetVisits = () => client.get("/admin/site-visits").then((r) => r.data);
export const adminUpdateVisit = (id, status) => client.put(`/admin/site-visits/${id}`, { status }).then((r) => r.data);
export const adminDeleteVisit = (id) => client.delete(`/admin/site-visits/${id}`).then((r) => r.data);
export const adminRunVisitReminders = (force = false) => client.post("/admin/visit-reminders/run", { force }).then((r) => r.data);
export const adminUpdateContent = (body) => client.put("/admin/content", body).then((r) => r.data);
export const adminCreateTeam = (m) => client.post("/admin/team", m).then((r) => r.data);
export const adminUpdateTeam = (id, m) => client.put(`/admin/team/${id}`, m).then((r) => r.data);
export const adminDeleteTeam = (id) => client.delete(`/admin/team/${id}`).then((r) => r.data);

export const adminGetPosts = () => client.get("/admin/posts").then((r) => r.data);
export const adminCreatePost = (p) => client.post("/admin/posts", p).then((r) => r.data);
export const adminUpdatePost = (id, p) => client.put(`/admin/posts/${id}`, p).then((r) => r.data);
export const adminDeletePost = (id) => client.delete(`/admin/posts/${id}`).then((r) => r.data);

export const adminGetUpdates = () => client.get("/admin/updates").then((r) => r.data);export const adminCreateUpdate = (p) => client.post("/admin/updates", p).then((r) => r.data);
export const adminUpdateUpdate = (id, p) => client.put(`/admin/updates/${id}`, p).then((r) => r.data);
export const adminDeleteUpdate = (id) => client.delete(`/admin/updates/${id}`).then((r) => r.data);
export const adminGetPromotions = () => client.get("/admin/promotions").then((r) => r.data);
export const adminCreatePromotion = (p) => client.post("/admin/promotions", p).then((r) => r.data);
export const adminUpdatePromotion = (id, p) => client.put(`/admin/promotions/${id}`, p).then((r) => r.data);
export const adminDeletePromotion = (id) => client.delete(`/admin/promotions/${id}`).then((r) => r.data);

// ---- Build history / "What's New" ----
export const getBuildHistory = () => client.get("/build-history").then((r) => r.data);
export const adminGetBuildHistory = () => client.get("/admin/build-history").then((r) => r.data);
export const adminCreateBuildEntry = (p) => client.post("/admin/build-history", p).then((r) => r.data);
export const adminUpdateBuildEntry = (id, p) => client.put(`/admin/build-history/${id}`, p).then((r) => r.data);
export const adminDeleteBuildEntry = (id) => client.delete(`/admin/build-history/${id}`).then((r) => r.data);

// ---- Live platform integrations (Meta publish/insights + Google read) ----
export const adminIntegrationsStatus = () => client.get("/admin/integrations/status").then((r) => r.data);
export const adminPublishPromotion = (id) => client.post(`/admin/promotions/${id}/publish`).then((r) => r.data);
export const adminRefreshPromotionInsights = (id) => client.post(`/admin/promotions/${id}/refresh-insights`).then((r) => r.data);
export const adminSearchConsole = (days = 28) => client.get("/admin/insights/search-console", { params: { days } }).then((r) => r.data);
export const adminBusinessProfile = () => client.get("/admin/insights/business-profile").then((r) => r.data);

// ---- AI SEO + lead comparison + Instagram import ----
export const adminGenerateSeo = (payload) => client.post("/admin/seo/generate", payload).then((r) => r.data);
export const adminPromotionsLeadsComparison = () => client.get("/admin/promotions/leads-comparison").then((r) => r.data);
export const adminImportInstagram = (limit = 25) => client.post("/admin/instagram/import", { limit }).then((r) => r.data);
export const adminAiDesign = (prompt) => client.post("/admin/ai/design", { prompt }).then((r) => r.data);

// ---- Sync & health ----
export const getHealth = () => client.get("/health").then((r) => r.data);
export const adminSyncStatus = () => client.get("/admin/sync/status").then((r) => r.data);
export const adminSyncRun = () => client.post("/admin/sync/run").then((r) => r.data);

export const uploadFile = (file) => {
  const fd = new FormData();
  fd.append("file", file);
  return client.post("/admin/upload", fd, { headers: { "Content-Type": "multipart/form-data" } }).then((r) => r.data);
};

export default client;
