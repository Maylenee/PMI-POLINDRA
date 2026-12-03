import { lazy, Suspense, useEffect, useState } from "react";
import { CalendarDays, GraduationCap, MapPin, MessageSquare, Shield } from "lucide-react";
import Chat from "./components/Chat";

// Peta (Leaflet), daftar, dan panel admin dimuat saat dibuka saja.
const Admin = lazy(() => import("./components/Admin"));
const MapView = lazy(() => import("./components/Views").then((m) => ({ default: m.MapView })));
const Pembimbing = lazy(() => import("./components/Views").then((m) => ({ default: m.Pembimbing })));
const Seminar = lazy(() => import("./components/Views").then((m) => ({ default: m.Seminar })));

type Tab = "chat" | "map" | "pembimbing" | "seminar" | "admin";

const TABS: { key: Exclude<Tab, "admin">; label: string; icon: React.ReactNode; title: string }[] = [
  { key: "chat", label: "Tanya PMI", icon: <MessageSquare size={15} />, title: "Tanya PMI" },
  { key: "map", label: "Sebaran", icon: <MapPin size={15} />, title: "Sebaran Industri" },
  { key: "pembimbing", label: "Pembimbing", icon: <GraduationCap size={15} />, title: "Mahasiswa dan Pembimbing" },
  { key: "seminar", label: "Jadwal Seminar", icon: <CalendarDays size={15} />, title: "Jadwal Seminar" },
];

export default function App() {
  const [tab, setTab] = useState<Tab>("chat");

  useEffect(() => {
    const name = tab === "admin" ? "Admin" : TABS.find((t) => t.key === tab)!.title;
    document.title = `${name} · PMI Polindra`;
  }, [tab]);

  // Tab "Tanya PMI" dan "Sebaran" muat satu layar: halaman tidak boleh scroll (hanya daftar di dalam kartu yang scroll).
  useEffect(() => {
    document.documentElement.classList.toggle("fit", tab === "chat" || tab === "map");
    return () => document.documentElement.classList.remove("fit");
  }, [tab]);

  if (tab === "admin") return <Suspense fallback={null}><Admin onExit={() => setTab("chat")} /></Suspense>;

  return (
    <>
      <header className="header">
        <div className="header-inner">
          <div className="brand">
            <img src="/logo.png" alt="Logo Politeknik Negeri Indramayu" />
            <div>
              <div className="brand-name">PMI Polindra</div>
              <div className="brand-sub">Program Magang Industri · Politeknik Negeri Indramayu</div>
            </div>
          </div>
          <nav className="nav" aria-label="Menu utama">
            {TABS.map((t) => (
              <button key={t.key} className="nav-item" aria-current={tab === t.key ? "page" : undefined} onClick={() => setTab(t.key)}>
                {t.icon} {t.label}
              </button>
            ))}
            <button className="nav-item nav-item--admin" onClick={() => setTab("admin")}>
              <Shield size={15} /> Admin
            </button>
          </nav>
        </div>
      </header>

      <main>
        <Suspense fallback={<div className="page muted">Memuat…</div>}>
          {tab === "chat" && <div className="page page--fit"><Chat /></div>}
          {tab === "map" && <MapView />}
          {tab === "pembimbing" && <Pembimbing />}
          {tab === "seminar" && <Seminar />}
        </Suspense>
      </main>
    </>
  );
}