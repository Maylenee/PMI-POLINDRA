import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  ArrowLeft, Building2, CalendarDays, Database, Download, GraduationCap, LayoutDashboard,
  LogOut, Pencil, Plus, RefreshCw, Trash2, Upload, Users,
} from "lucide-react";
import {
  adminLogin, AuthError, clearToken, deletePmiRow, getToken, ragAdmin, replacePmiData, savePmiRow, uploadRagFile,
  type PmiKind, type RagAdminResult,
} from "../api";
import {
  cachedPmiData, fetchPmiData, genId, PRODI_LABEL,
  type Industri, type KelompokSeminar, type LoadedPmiData, type Mahasiswa, type Pembimbing, type PmiData,
} from "../data";

// ── Login ────────────────────────────────────────────────────────────────────
// Diverifikasi di server (ADMIN_USERNAME / ADMIN_PASSWORD). Token bertanda tangan disimpan di browser.
const authed = () => !!getToken();

function Login({ onLogin, onExit }: { onLogin: () => void; onExit: () => void }) {
  const [user, setUser] = useState("");
  const [pass, setPass] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await adminLogin(user.trim(), pass);
      onLogin();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal masuk.");
      setBusy(false);
    }
  }

  return (
    <div className="page">
      <form className="card card--hard login" onSubmit={submit}>
        <img src="/logo.png" alt="Logo Politeknik Negeri Indramayu" />
        <h1>Panel Admin PMI</h1>
        <p className="muted">Masuk untuk mengelola data magang.</p>
        <div className="field">
          <label htmlFor="u">Username</label>
          <input id="u" className="input" value={user} autoFocus autoComplete="username" onChange={(e) => { setUser(e.target.value); setError(""); }} />
        </div>
        <div className="field">
          <label htmlFor="p">Password</label>
          <input id="p" className="input" type="password" value={pass} autoComplete="current-password" onChange={(e) => { setPass(e.target.value); setError(""); }} />
        </div>
        {error && <p className="error-text" role="alert" style={{ marginTop: 10 }}>{error}</p>}
        <button className="btn btn--primary" type="submit" disabled={busy}>{busy ? "Memeriksa…" : "Masuk"}</button>
        <button className="btn btn--sm" type="button" style={{ marginTop: 12, width: "100%", justifyContent: "center", boxShadow: "none", border: 0 }} onClick={onExit}>
          <ArrowLeft size={14} /> Kembali ke situs
        </button>
      </form>
    </div>
  );
}

// ── Konfigurasi entitas (satu definisi → tabel + form) ───────────────────────
type EntityKey = "industri" | "mahasiswa" | "pembimbing" | "kelompok";
type Opt = [string, string];
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

interface Field {
  key: string;
  label: string;
  type?: "text" | "number" | "date" | "select" | "multi";
  step?: string;
  options?: (d: PmiData) => Opt[];
}
interface Entity {
  title: string;
  one: string;
  blank: () => Row;
  fields: Field[];
  cols: { head: string; cell: (i: any, d: PmiData) => ReactNode }[]; // eslint-disable-line @typescript-eslint/no-explicit-any
}

const PRODI_OPTS: Opt[] = [["TI", "D3 Teknik Informatika"], ["SIKC", "D4 Sistem Informasi Kota Cerdas"]];
const pembimbingOpts = (d: PmiData): Opt[] => [["", "— pilih —"], ...d.pembimbing.map((p): Opt => [p.id, p.nama])];
const nameOf = <T extends { id: string; nama: string }>(list: T[], id: string) => list.find((x) => x.id === id)?.nama ?? "-";

const ENTITIES: Record<EntityKey, Entity> = {
  industri: {
    title: "Industri", one: "Industri",
    blank: () => ({ id: genId(), nama: "", alamat: "", kota: "", kontak: "", telepon: "", kuota: 1, tipe: "eksisting", lat: -6.4, lng: 108.3 }),
    fields: [
      { key: "nama", label: "Nama industri" },
      { key: "alamat", label: "Alamat" },
      { key: "kota", label: "Kota / kabupaten" },
      { key: "kontak", label: "Kontak person" },
      { key: "telepon", label: "Telepon" },
      { key: "kuota", label: "Kuota magang", type: "number" },
      { key: "tipe", label: "Tipe", type: "select", options: () => [["eksisting", "Eksisting"], ["baru", "Baru"]] },
      { key: "lat", label: "Latitude", type: "number", step: "0.0001" },
      { key: "lng", label: "Longitude", type: "number", step: "0.0001" },
    ],
    cols: [
      { head: "Nama", cell: (i: Industri) => i.nama },
      { head: "Kota", cell: (i: Industri) => i.kota },
      { head: "Kontak", cell: (i: Industri) => `${i.kontak} · ${i.telepon}` },
      { head: "Kuota", cell: (i: Industri) => i.kuota },
      { head: "Tipe", cell: (i: Industri) => <span className={`badge badge--${i.tipe}`}>{i.tipe}</span> },
    ],
  },
  mahasiswa: {
    title: "Mahasiswa", one: "Mahasiswa",
    blank: () => ({ id: genId(), nama: "", nim: "", kelas: "", prodi: "TI", industriId: "", pembimbingId: "", status: "proses" }),
    fields: [
      { key: "nama", label: "Nama" },
      { key: "nim", label: "NIM" },
      { key: "prodi", label: "Program studi", type: "select", options: () => PRODI_OPTS },
      { key: "kelas", label: "Kelas", type: "select", options: () => [["", "— pilih —"], ["2A", "2A"], ["2B", "2B"], ["3A", "3A"], ["3B", "3B"]] },
      { key: "industriId", label: "Industri tujuan", type: "select", options: (d) => [["", "— pilih —"], ...d.industri.map((i): Opt => [i.id, i.nama])] },
      { key: "pembimbingId", label: "Dosen pembimbing", type: "select", options: pembimbingOpts },
      { key: "status", label: "Status", type: "select", options: () => [["proses", "Proses penerimaan"], ["diterima", "Diterima"]] },
    ],
    cols: [
      { head: "Nama", cell: (m: Mahasiswa) => m.nama },
      { head: "NIM", cell: (m: Mahasiswa) => <span className="mono">{m.nim}</span> },
      { head: "Prodi", cell: (m: Mahasiswa) => PRODI_LABEL[m.prodi] },
      { head: "Industri", cell: (m: Mahasiswa, d) => nameOf(d.industri, m.industriId) },
      { head: "Status", cell: (m: Mahasiswa) => <span className={`badge badge--${m.status}`}>{m.status}</span> },
    ],
  },
  pembimbing: {
    title: "Pembimbing", one: "Pembimbing",
    blank: () => ({ id: genId(), nama: "", nidn: "", prodi: "TI" }),
    fields: [
      { key: "nama", label: "Nama dosen" },
      { key: "nidn", label: "NIDN" },
      { key: "prodi", label: "Program studi", type: "select", options: () => PRODI_OPTS },
    ],
    cols: [
      { head: "Nama", cell: (p: Pembimbing) => p.nama },
      { head: "NIDN", cell: (p: Pembimbing) => <span className="mono">{p.nidn}</span> },
      { head: "Prodi", cell: (p: Pembimbing) => PRODI_LABEL[p.prodi] },
    ],
  },
  kelompok: {
    title: "Kelompok Seminar", one: "Kelompok",
    blank: () => ({ id: genId(), nama: "", tanggal: "", waktu: "", ruang: "", mahasiswaIds: [], pembimbingId: "" }),
    fields: [
      { key: "nama", label: "Nama kelompok" },
      { key: "tanggal", label: "Tanggal", type: "date" },
      { key: "waktu", label: "Waktu (mis. 09:00 - 11:00)" },
      { key: "ruang", label: "Ruang" },
      { key: "pembimbingId", label: "Dosen pembimbing", type: "select", options: pembimbingOpts },
      { key: "mahasiswaIds", label: "Anggota (Ctrl/Cmd + klik)", type: "multi", options: (d) => d.mahasiswa.map((m): Opt => [m.id, `${m.nama} (${m.nim})`]) },
    ],
    cols: [
      { head: "Kelompok", cell: (k: KelompokSeminar) => k.nama },
      { head: "Jadwal", cell: (k: KelompokSeminar) => [k.tanggal, k.waktu].filter(Boolean).join(" · ") || "-" },
      { head: "Ruang", cell: (k: KelompokSeminar) => k.ruang || "-" },
      { head: "Anggota", cell: (k: KelompokSeminar, d) => d.mahasiswa.filter((m) => k.mahasiswaIds.includes(m.id)).map((m) => m.nama).join(", ") || "-" },
      { head: "Pembimbing", cell: (k: KelompokSeminar, d) => nameOf(d.pembimbing, k.pembimbingId) },
    ],
  },
};

const NAV: { key: "dashboard" | EntityKey | "rag"; label: string; icon: ReactNode }[] = [
  { key: "dashboard", label: "Ringkasan", icon: <LayoutDashboard size={17} /> },
  { key: "industri", label: "Industri", icon: <Building2 size={17} /> },
  { key: "mahasiswa", label: "Mahasiswa", icon: <Users size={17} /> },
  { key: "pembimbing", label: "Pembimbing", icon: <GraduationCap size={17} /> },
  { key: "kelompok", label: "Seminar", icon: <CalendarDays size={17} /> },
  { key: "rag", label: "Basis pengetahuan", icon: <Database size={17} /> },
];
type Page = (typeof NAV)[number]["key"];

// ── Form ─────────────────────────────────────────────────────────────────────
function EntityForm({ type, initial, data, onSave, onCancel }: { type: EntityKey; initial: Row; data: PmiData; onSave: (r: Row) => void; onCancel: () => void }) {
  const ent = ENTITIES[type];
  const [form, setForm] = useState<Row>(initial);
  const [error, setError] = useState("");
  const set = (k: string, v: unknown) => setForm((f) => ({ ...f, [k]: v }));

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!String(form.nama ?? "").trim()) return setError("Nama wajib diisi.");
    onSave(form);
  }

  return (
    <form className="card form-card" onSubmit={submit}>
      <div className="card-head"><h3>{initial.__edit ? "Ubah" : "Tambah"} {ent.one}</h3></div>
      <div className="card-body">
        <div className="form-grid">
          {ent.fields.map((f) => {
            const id = `f-${f.key}`;
            return (
              <div className="field" key={f.key}>
                <label htmlFor={id}>{f.label}</label>
                {f.type === "select" ? (
                  <select id={id} className="select" value={form[f.key] ?? ""} onChange={(e) => set(f.key, e.target.value)}>
                    {f.options!(data).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </select>
                ) : f.type === "multi" ? (
                  <select id={id} className="select" multiple size={5} value={form[f.key] ?? []} onChange={(e) => set(f.key, Array.from(e.target.selectedOptions, (o) => o.value))}>
                    {f.options!(data).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </select>
                ) : (
                  <input
                    id={id} className="input" type={f.type ?? "text"} step={f.step}
                    value={form[f.key] ?? ""}
                    onChange={(e) => set(f.key, f.type === "number" ? Number(e.target.value) : e.target.value)}
                  />
                )}
              </div>
            );
          })}
        </div>
        {error && <p className="error-text" role="alert" style={{ marginTop: 12 }}>{error}</p>}
        <div className="form-actions">
          <button className="btn btn--primary" type="submit">Simpan</button>
          <button className="btn" type="button" onClick={onCancel}>Batal</button>
        </div>
      </div>
    </form>
  );
}

// ── Basis pengetahuan (RAG) ──────────────────────────────────────────────────
const MAX_UPLOAD_MB = 8;
const SOURCE_LABEL: Record<string, string> = { build: "bawaan", upload: "unggahan", sync: "sinkron data" };
const fmtTime = (s?: string | null) => {
  const d = s ? new Date(s) : null;
  return d && !isNaN(+d) ? d.toLocaleString("id-ID", { dateStyle: "medium", timeStyle: "short" }) : "-";
};

function KnowledgePanel({ onAuthLost }: { onAuthLost: () => void }) {
  const [info, setInfo] = useState<RagAdminResult | null>(null);
  const [error, setError] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState("");

  const run = useCallback(async (label: string, job: () => Promise<RagAdminResult>, done: (r: RagAdminResult) => string) => {
    setBusy(label); setError(""); setMsg("");
    try {
      const r = await job();
      setInfo(r);
      setMsg(done(r));
    } catch (e) {
      if (e instanceof AuthError) return onAuthLost();
      setError(e instanceof Error ? e.message : "Gagal.");
    } finally {
      setBusy("");
    }
  }, [onAuthLost]);

  useEffect(() => { run("Memuat…", () => ragAdmin("status"), () => ""); }, [run]);

  const embedLabel = (e?: string) => (e === "api" ? "gateway" : "lokal");
  const off = !!busy || !info?.dbConfigured;

  const syncData = () => run("Menyinkronkan data PMI…", () => ragAdmin("sync_data"),
    (r) => `Data PMI disinkronkan ke RAG: ${r.document?.chunks} potongan (embedding ${embedLabel(r.document?.embedder)}).`);
  const reindex = () => run("Membangun ulang embedding…", () => ragAdmin("reindex"), () => "Embedding semua dokumen dibangun ulang.");
  const importBuild = () => {
    if (!confirm("Dokumen bawaan deploy akan menimpa dokumen dengan nama yang sama (termasuk data PMI hasil sinkron). Lanjut?")) return;
    run("Memuat dokumen bawaan…", () => ragAdmin("import_build"), (r) => `${r.imported?.length ?? 0} dokumen bawaan dimuat ulang.`);
  };
  const remove = (docId: string, name: string) => {
    if (!confirm(`Hapus "${name}" dari basis pengetahuan?`)) return;
    run("Menghapus…", () => ragAdmin("delete", { docId }), () => "Dokumen dihapus.");
  };
  function upload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (file.size > MAX_UPLOAD_MB * 1024 * 1024) { setMsg(""); setError(`File terlalu besar (maks ${MAX_UPLOAD_MB} MB).`); return; }
    run(`Mengindeks ${file.name}…`, () => uploadRagFile(file), (r) => `"${r.document?.name}" diindeks: ${r.document?.chunks} potongan (embedding ${embedLabel(r.document?.embedder)}).`);
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1 className="page-title">Basis pengetahuan</h1>
          <p className="page-lead">Dokumen yang dipakai asisten untuk menjawab. Retrieval berbasis vektor, hanya potongan paling relevan yang dikirim ke model.</p>
        </div>
      </div>

      {info && !info.dbConfigured && (
        <div className="note" style={{ marginBottom: 16 }}>
          <b>Database belum dikonfigurasi.</b> Isi <code>TURSO_DATABASE_URL</code> dan <code>TURSO_AUTH_TOKEN</code> di environment, lalu deploy ulang.
          Sementara ini hanya dokumen bawaan deploy yang dibaca, dan tombol di bawah dinonaktifkan.
        </div>
      )}

      <div className="card" style={{ marginBottom: 20 }}>
        <div className="card-head">
          <h3>Picu RAG</h3>
          <span style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {info && <span className="badge">{info.storage === "turso" ? "database Turso" : "berkas bawaan"}</span>}
            {info?.dbConfigured && (info.dataStale
              ? <span className="badge badge--proses">data berubah, belum disinkron</span>
              : <span className="badge badge--diterima">data sudah sinkron</span>)}
          </span>
        </div>
        <div className="card-body">
          <div className="quick" style={{ margin: 0 }}>
            <button className="btn btn--primary" disabled={off} onClick={syncData}><RefreshCw size={15} /> Sinkronkan data PMI</button>
            <label className="btn" style={{ cursor: off ? "not-allowed" : "pointer", opacity: off ? 0.5 : 1 }}>
              <Upload size={15} /> Unggah dokumen
              <input type="file" accept=".pdf,.txt,.md" hidden disabled={off} onChange={upload} />
            </label>
            <button className="btn" disabled={off} onClick={reindex}><Database size={15} /> Bangun ulang embedding</button>
            <button className="btn" disabled={off} onClick={importBuild}><Download size={15} /> Muat dokumen bawaan</button>
          </div>
          <p className="muted" style={{ marginTop: 12 }}>
            Sinkron data menulis ulang dokumen <span className="mono">pmi-data</span> dari data industri, mahasiswa, pembimbing, dan seminar terbaru.
            Unggah menerima PDF, TXT, atau MD (maks {MAX_UPLOAD_MB} MB); nama file yang sama menggantikan dokumen lama.
            {info && !info.gatewayConfigured && " Gateway embedding belum diatur, jadi embedding memakai mode lokal (kualitas lebih rendah); setelah AI_GATEWAY_API_KEY dan AI_GATEWAY_BASE_URL diisi, klik Bangun ulang embedding."}
          </p>
          {busy && <p role="status" style={{ marginTop: 10 }}>{busy}</p>}
          {msg && !busy && <p role="status" style={{ marginTop: 10 }}>{msg}</p>}
          {error && <p className="error-text" role="alert" style={{ marginTop: 10 }}>{error}</p>}
        </div>
      </div>

      <div className="card">
        <div className="table-wrap">
          <table>
            <thead><tr><th>Dokumen</th><th>Sumber</th><th>Halaman</th><th>Potongan</th><th>Ukuran</th><th>Embedding</th><th>Diperbarui</th><th /></tr></thead>
            <tbody>
              {!info && !error && <tr><td colSpan={8} className="empty">Memuat…</td></tr>}
              {info && info.documents.length === 0 && <tr><td colSpan={8} className="empty">Belum ada dokumen.</td></tr>}
              {info?.documents.map((d) => (
                <tr key={d.docId}>
                  <td>{d.name}</td>
                  <td><span className="badge">{SOURCE_LABEL[d.source ?? "build"] ?? d.source}</span></td>
                  <td>{d.pages}</td><td>{d.chunks}</td>
                  <td>{(d.bytes / 1024).toFixed(0)} KB</td>
                  <td><span className="badge">{embedLabel(d.embedder)}</span></td>
                  <td>{fmtTime(d.updatedAt)}</td>
                  <td>
                    <div className="row-actions">
                      <button className="btn btn--sm btn--danger" disabled={off} onClick={() => remove(d.docId, d.name)}><Trash2 size={13} /> Hapus</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

// ── Panel ────────────────────────────────────────────────────────────────────
export default function Admin({ onExit }: { onExit: () => void }) {
  const [ok, setOk] = useState(authed);
  if (!ok) return <Login onLogin={() => setOk(true)} onExit={onExit} />;
  return <Panel onExit={onExit} onLogout={() => { clearToken(); setOk(false); }} />;
}

function Panel({ onExit, onLogout }: { onExit: () => void; onLogout: () => void }) {
  const [data, setData] = useState<PmiData>(cachedPmiData);
  const [storage, setStorage] = useState<LoadedPmiData["storage"] | "loading">("loading");
  const [page, setPage] = useState<Page>("dashboard");
  const [form, setForm] = useState<Row | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(0);
  const [needsSync, setNeedsSync] = useState(false);

  const reload = useCallback(
    () => fetchPmiData().then((r) => { setData(r.data); setStorage(r.storage); }),
    [],
  );
  useEffect(() => { reload(); }, [reload]);

  /** Perbarui tampilan langsung, simpan ke database; bila gagal, tampilkan pesan dan muat ulang dari server. */
  async function mutate(next: (d: PmiData) => PmiData, call: () => Promise<unknown>) {
    setData(next);
    setError("");
    setSaving((n) => n + 1);
    try {
      await call();
      setNeedsSync(true);
    } catch (e) {
      if (e instanceof AuthError) return onLogout();
      setError(e instanceof Error ? e.message : "Gagal menyimpan.");
      await reload();
    } finally {
      setSaving((n) => n - 1);
    }
  }

  const go = (p: Page) => { setPage(p); setForm(null); };
  const entity = page in ENTITIES ? (page as EntityKey) : null;

  function save(type: EntityKey, row: Row) {
    const { __edit, ...clean } = row;
    mutate((d) => {
      const list = d[type] as Row[];
      const next = __edit ? list.map((x) => (x.id === clean.id ? clean : x)) : [...list, clean];
      return { ...d, [type]: next };
    }, () => savePmiRow(type as PmiKind, clean));
    setForm(null);
  }

  function remove(type: EntityKey, id: string) {
    if (!confirm("Hapus data ini?")) return;
    mutate((d) => ({ ...d, [type]: (d[type] as Row[]).filter((x) => x.id !== id) }), () => deletePmiRow(type as PmiKind, id));
  }

  function exportJson() {
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
    Object.assign(document.createElement("a"), { href: url, download: "pmi-data.json" }).click();
    URL.revokeObjectURL(url);
  }

  function importJson(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    file.text().then((t) => {
      try {
        const d = JSON.parse(t);
        const next: PmiData = { industri: d.industri ?? [], mahasiswa: d.mahasiswa ?? [], pembimbing: d.pembimbing ?? [], kelompok: d.kelompok ?? [] };
        if (!confirm("Impor akan MENGGANTI seluruh data di database. Lanjut?")) return;
        mutate(() => next, () => replacePmiData(next));
      } catch {
        alert("File JSON tidak valid.");
      }
    });
  }

  const n = (fn: (x: Mahasiswa) => boolean) => data.mahasiswa.filter(fn).length;

  return (
    <div className="admin">
      <aside className="admin-side">
        <div className="admin-brand"><img src="/logo.png" alt="" /> PMI Admin</div>
        {NAV.map((item) => (
          <button key={item.key} className="admin-link" aria-current={page === item.key ? "page" : undefined} onClick={() => go(item.key)}>
            {item.icon} {item.label}
            {item.key in ENTITIES && <span className="count">{data[item.key as EntityKey].length}</span>}
          </button>
        ))}
        <div className="admin-sep">
          <button className="admin-link" onClick={onExit}><ArrowLeft size={17} /> Lihat situs</button>
          <label className="admin-link" style={{ cursor: "pointer" }}><Upload size={17} /> Impor JSON<input type="file" accept=".json" hidden onChange={importJson} /></label>
          <button className="admin-link" onClick={exportJson}><Download size={17} /> Ekspor JSON</button>
          <button className="admin-link" onClick={onLogout}><LogOut size={17} /> Keluar</button>
        </div>
      </aside>

      <main className="admin-main">
        {storage === "none" && (
          <div className="note" style={{ marginBottom: 16 }}>
            <b>Database belum dikonfigurasi.</b> Perubahan tidak dapat disimpan. Isi <code>TURSO_DATABASE_URL</code> dan <code>TURSO_AUTH_TOKEN</code> di environment, lalu deploy ulang.
          </div>
        )}
        {storage === "offline" && <div className="note" style={{ marginBottom: 16 }}>Server tidak dapat dihubungi; menampilkan salinan terakhir. Perubahan tidak akan tersimpan.</div>}
        {error && <p className="error-text" role="alert" style={{ marginBottom: 16 }}>{error}</p>}
        {saving > 0 && <p role="status" className="muted" style={{ marginBottom: 16 }}>Menyimpan…</p>}
        {needsSync && page !== "rag" && saving === 0 && !error && (
          <div className="note" style={{ marginBottom: 16, display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
            <span>Data berubah. Asisten memakai data lama sampai disinkronkan ke RAG.</span>
            <button className="btn btn--sm" onClick={() => go("rag")}><RefreshCw size={13} /> Buka Basis pengetahuan</button>
          </div>
        )}
        {page === "dashboard" && (
          <>
            <div className="page-head"><h1 className="page-title">Ringkasan</h1></div>
            <div className="stats">
              <div className="stat"><div className="stat-n">{data.industri.length}</div><div className="stat-l">Industri · {data.industri.filter((i) => i.tipe === "baru").length} baru</div></div>
              <div className="stat"><div className="stat-n">{data.mahasiswa.length}</div><div className="stat-l">Mahasiswa · {n((m) => m.status === "diterima")} diterima, {n((m) => m.status === "proses")} proses</div></div>
              <div className="stat"><div className="stat-n">{data.pembimbing.length}</div><div className="stat-l">Dosen pembimbing</div></div>
              <div className="stat"><div className="stat-n">{data.industri.reduce((a, i) => a + i.kuota, 0)}</div><div className="stat-l">Total kuota magang</div></div>
            </div>
            <div className="quick">
              {(["industri", "mahasiswa", "pembimbing", "kelompok"] as EntityKey[]).map((k) => (
                <button key={k} className="btn" onClick={() => { setPage(k); setForm(ENTITIES[k].blank()); }}><Plus size={15} /> {ENTITIES[k].one}</button>
              ))}
            </div>
            <div className="card">
              <div className="card-head"><h3>Industri terbaru</h3></div>
              <div className="table-wrap">
                <table>
                  <thead><tr><th>Nama</th><th>Kota</th><th>Tipe</th><th>Kuota</th></tr></thead>
                  <tbody>
                    {data.industri.length === 0 && <tr><td colSpan={4} className="empty">Belum ada data.</td></tr>}
                    {[...data.industri].reverse().slice(0, 5).map((i) => (
                      <tr key={i.id}><td>{i.nama}</td><td>{i.kota}</td><td><span className={`badge badge--${i.tipe}`}>{i.tipe}</span></td><td>{i.kuota}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}

        {page === "rag" && <KnowledgePanel onAuthLost={onLogout} />}

        {entity && (
          <>
            <div className="page-head">
              <h1 className="page-title">{ENTITIES[entity].title}</h1>
              <button className="btn btn--gold" onClick={() => setForm(ENTITIES[entity].blank())}><Plus size={15} /> Tambah {ENTITIES[entity].one}</button>
            </div>

            {form && (
              <EntityForm key={form.id} type={entity} initial={form} data={data} onSave={(r) => save(entity, r)} onCancel={() => setForm(null)} />
            )}

            <div className="card">
              <div className="table-wrap">
                <table>
                  <thead><tr>{ENTITIES[entity].cols.map((c) => <th key={c.head}>{c.head}</th>)}<th /></tr></thead>
                  <tbody>
                    {(data[entity] as Row[]).length === 0 && <tr><td colSpan={ENTITIES[entity].cols.length + 1} className="empty">Belum ada data.</td></tr>}
                    {(data[entity] as Row[]).map((item) => (
                      <tr key={item.id}>
                        {ENTITIES[entity].cols.map((c) => <td key={c.head}>{c.cell(item, data)}</td>)}
                        <td>
                          <div className="row-actions">
                            <button className="btn btn--sm" onClick={() => setForm({ ...item, __edit: true })}><Pencil size={13} /> Ubah</button>
                            <button className="btn btn--sm btn--danger" onClick={() => remove(entity, item.id)}><Trash2 size={13} /> Hapus</button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}
      </main>
    </div>
  );
}
