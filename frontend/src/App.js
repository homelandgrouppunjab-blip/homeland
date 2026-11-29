import "@/App.css";
import { BrowserRouter, Routes, Route } from "react-router-dom";
import { Toaster } from "@/components/ui/sonner";
import { AuthProvider } from "@/context/AuthContext";
import { Analytics } from "@vercel/analytics/react";

import PublicLayout from "@/components/PublicLayout";
import Home from "@/pages/Home";
import Projects from "@/pages/Projects";
import ProjectDetail from "@/pages/ProjectDetail";
import Compare from "@/pages/Compare";
import About from "@/pages/About";
import Benchmark from "@/pages/Benchmark";
import Vision from "@/pages/Vision";
import Upcoming from "@/pages/Upcoming";
import Brochures from "@/pages/Brochures";
import Rera from "@/pages/Rera";
import Contact from "@/pages/Contact";
import Locations from "@/pages/Locations";
import BookVisit from "@/pages/BookVisit";
import Insights from "@/pages/Insights";
import PostDetail from "@/pages/PostDetail";
import Updates from "@/pages/Updates";
import WhatsNew from "@/pages/WhatsNew";
import Account from "@/pages/Account";
import Legal from "@/pages/Legal";
import NotFound from "@/pages/NotFound";

import AdminLogin from "@/pages/admin/AdminLogin";
import ProtectedRoute from "@/pages/admin/ProtectedRoute";
import AdminLayout from "@/pages/admin/AdminLayout";
import AdminDashboard from "@/pages/admin/AdminDashboard";
import AdminProjects from "@/pages/admin/AdminProjects";
import AdminLeads from "@/pages/admin/AdminLeads";
import AdminVisits from "@/pages/admin/AdminVisits";
import AdminContent from "@/pages/admin/AdminContent";
import AdminTeam from "@/pages/admin/AdminTeam";
import AdminBlog from "@/pages/admin/AdminBlog";
import AdminUpdates from "@/pages/admin/AdminUpdates";
import AdminPromotions from "@/pages/admin/AdminPromotions";
import AdminBuildHistory from "@/pages/admin/AdminBuildHistory";
import AdminSync from "@/pages/admin/AdminSync";
import ThemeApplier from "@/components/ThemeApplier";
import { UserProvider } from "@/context/UserAuthContext";

function App() {
  return (
    <div className="App">
      <AuthProvider>
        <BrowserRouter>
          <ThemeApplier />
          <UserProvider>
          <Routes>
            <Route element={<PublicLayout />}>
              <Route path="/" element={<Home />} />
              <Route path="/projects" element={<Projects />} />
              <Route path="/projects/:slug" element={<ProjectDetail />} />
              <Route path="/compare" element={<Compare />} />
              <Route path="/about" element={<About />} />
              <Route path="/benchmark" element={<Benchmark />} />
              <Route path="/vision" element={<Vision />} />
              <Route path="/upcoming" element={<Upcoming />} />
              <Route path="/brochures" element={<Brochures />} />
              <Route path="/rera" element={<Rera />} />
              <Route path="/contact" element={<Contact />} />
              <Route path="/locations" element={<Locations />} />
              <Route path="/book-visit" element={<BookVisit />} />
              <Route path="/insights" element={<Insights />} />
              <Route path="/insights/:slug" element={<PostDetail />} />
              <Route path="/updates" element={<Updates />} />
              <Route path="/whats-new" element={<WhatsNew />} />
              <Route path="/account" element={<Account />} />
              <Route path="/legal/:doc" element={<Legal />} />
            </Route>

            <Route path="/admin/login" element={<AdminLogin />} />
            <Route element={<ProtectedRoute />}>
              <Route element={<AdminLayout />}>
                <Route path="/admin" element={<AdminDashboard />} />
                <Route path="/admin/projects" element={<AdminProjects />} />
                <Route path="/admin/leads" element={<AdminLeads />} />
                <Route path="/admin/visits" element={<AdminVisits />} />
                <Route path="/admin/content" element={<AdminContent />} />
                <Route path="/admin/team" element={<AdminTeam />} />
                <Route path="/admin/blog" element={<AdminBlog />} />
                <Route path="/admin/updates" element={<AdminUpdates />} />
                <Route path="/admin/promotions" element={<AdminPromotions />} />
                <Route path="/admin/build-history" element={<AdminBuildHistory />} />
                <Route path="/admin/sync" element={<AdminSync />} />
              </Route>
            </Route>

            <Route path="*" element={<NotFound />} />
          </Routes>
          <Toaster position="top-right" richColors theme="dark" />
          </UserProvider>
        </BrowserRouter>
      </AuthProvider>
      <Analytics />
    </div>
  );
}

export default App;
