import { useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { ChevronLeft, ChevronRight, Download } from "lucide-react";
import { PRODI_LABEL, usePmiData, type Industri } from "../data";

const HARI = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];
const BULAN = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function downloadCsv(filename: string, rows: string[][]) {
  const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n");
  const url = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: filename });
  a.click();
  URL.revokeObjectURL(url);
}

function PageHead({ title, lead, children }: { title: string; lead?: string; children?: React.ReactNode }) {
  return (
    <div className="page-head">
      <div>
        <h1 className="page-title">{title}</h1>
        {lead && <p className="page-lead">{lead}</p>}
      </div>
      {children}
    </div>
  );
}

// ── Sebaran industri ─────────────────────────────────────────────────────────
export function MapView() {
  const data = usePmiData();
  const mapEl = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const [selected, setSelected] = useState<string | null>(null);

  const pesertaOf = (id: string) => data.mahasiswa.filter((m) => m.industriId === id);

  useEffect(() => {
    if (!mapEl.current) return;
    const m = L.map(mapEl.current).setView([-6.4, 108.3], 10);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: "&copy; OpenStreetMap",
    }).addTo(m);

    for (const ind of data.industri) {
      if (!ind.lat || !ind.lng) continue;
      const peserta = pesertaOf(ind.id);
      L.marker([ind.lat, ind.lng], {
        icon: L.divIcon({ className: "", html: `<div class="pin pin--${ind.tipe}"></div>`, iconSize: [22, 22], iconAnchor: [11, 11] }),
      })
        .addTo(m)
        .bindPopup(
          `<h3>${esc(ind.nama)}</h3>${esc(ind.alamat)}, ${esc(ind.kota)}<br>${esc(ind.kontak)} · ${esc(ind.telepon)}<br>` +
            `<b>${peserta.length}</b> peserta · kuota ${ind.kuota}` +
            (peserta.length ? "<br>" + peserta.map((p) => esc(p.nama)).join(", ") : ""),
        )
        .on("click", () => setSelected(ind.id));
    }
    const pts = data.industri.filter((i) => i.lat && i.lng).map((i) => [i.lat, i.lng] as [number, number]);
    if (pts.length) m.fitBounds(pts, { padding: [40, 40], maxZoom: 11 });
    map.current = m;

    // Kotak peta berubah ukuran setelah layout selesai (mode muat-satu-layar, resize jendela):
    // hitung ulang ukuran supaya tile tidak bergeser atau keluar dari kotak.
    const el = mapEl.current;
    const ro = new ResizeObserver(() => m.invalidateSize());
    ro.observe(el);
    const raf = requestAnimationFrame(() => {
      m.invalidateSize();
      if (pts.length) m.fitBounds(pts, { padding: [40, 40], maxZoom: 11 });
    });
    return () => { cancelAnimationFrame(raf); ro.disconnect(); m.remove(); map.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  const focus = (i: Industri) => {
    setSelected(i.id);
    map.current?.flyTo([i.lat, i.lng], 14, { duration: 0.7 });
  };

  const group = (tipe: Industri["tipe"], label: string) => {
    const list = data.industri.filter((i) => i.tipe === tipe);
    return (
      <>
        <div className="map-group">{label} · {list.length}</div>
        {list.map((i) => (
          <button key={i.id} className="map-item" aria-pressed={selected === i.id} onClick={() => focus(i)}>
            <b>{i.nama}</b>
            <span>{i.kota} · {pesertaOf(i.id).length}/{i.kuota} peserta</span>
          </button>
        ))}
      </>
    );
  };

  return (
    <div className="page">
      <PageHead title="Sebaran Industri" lead={`${data.industri.length} industri mitra, ${data.mahasiswa.length} mahasiswa peserta PMI.`} />
      <div className="map-layout">
        <div className="card map-list">{group("eksisting", "Mitra eksisting")}{group("baru", "Mitra baru")}</div>
        <div className="map-box" ref={mapEl} />
      </div>
    </div>
  );
}

// ── Daftar mahasiswa dan dosen pembimbing ────────────────────────────────────
export function Pembimbing() {
  const data = usePmiData();
  const [q, setQ] = useState("");
  const [size, setSize] = useState(10);
  const [page, setPage] = useState(1);

  const rows = useMemo(
    () =>
      data.mahasiswa.map((m) => {
        const ind = data.industri.find((i) => i.id === m.industriId);
        return {
          prodi: PRODI_LABEL[m.prodi],
          kota: ind?.kota ?? "-",
          industri: ind?.nama ?? "-",
          nama: m.nama,
          nim: m.nim,
          kelas: m.kelas,
          pembimbing: data.pembimbing.find((p) => p.id === m.pembimbingId)?.nama ?? "-",
        };
      }),
    [data],
  );

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    return s ? rows.filter((r) => Object.values(r).some((v) => v.toLowerCase().includes(s))) : rows;
  }, [rows, q]);

  const pages = size ? Math.max(1, Math.ceil(filtered.length / size)) : 1;
  const current = Math.min(page, pages);
  const shown = size ? filtered.slice((current - 1) * size, current * size) : filtered;
  const from = filtered.length ? (size ? (current - 1) * size + 1 : 1) : 0;
  const to = size ? Math.min(current * size, filtered.length) : filtered.length;

  const count = (p: string) => rows.filter((r) => r.prodi === p).length;

  return (
    <div className="page">
      <PageHead title="Mahasiswa dan Pembimbing" lead="Penempatan magang, industri tujuan, dan dosen pembimbing tiap mahasiswa." />
      <div className="stats">
        <div className="stat"><div className="stat-n">{rows.length}</div><div className="stat-l">Mahasiswa</div></div>
        <div className="stat"><div className="stat-n">{count("D3 TI")}</div><div className="stat-l">D3 TI</div></div>
        <div className="stat"><div className="stat-n">{count("D4 SIKC")}</div><div className="stat-l">D4 SIKC</div></div>
        <div className="stat"><div className="stat-n">{new Set(rows.map((r) => r.industri)).size}</div><div className="stat-l">Industri tujuan</div></div>
      </div>

      <div className="card">
        <div className="toolbar">
          <input className="input" type="search" placeholder="Cari nama, industri, pembimbing…" aria-label="Cari" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
          <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
            <select className="select" style={{ width: "auto" }} aria-label="Baris per halaman" value={size} onChange={(e) => { setSize(Number(e.target.value)); setPage(1); }}>
              {[10, 25, 50].map((n) => <option key={n} value={n}>{n} baris</option>)}
              <option value={0}>Semua</option>
            </select>
            <button
              className="btn btn--sm"
              onClick={() => downloadCsv("mahasiswa-pmi.csv", [["Program Studi", "Kota", "Industri", "Nama", "NIM", "Kelas", "Pembimbing"], ...filtered.map((r) => [r.prodi, r.kota, r.industri, r.nama, r.nim, r.kelas, r.pembimbing])])}
            >
              <Download size={14} /> CSV
            </button>
          </div>
        </div>

        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>Nama</th><th>NIM</th><th>Prodi</th><th>Kelas</th><th>Industri</th><th>Kota</th><th>Pembimbing</th></tr>
            </thead>
            <tbody>
              {shown.length === 0 && <tr><td colSpan={7} className="empty">Tidak ada data yang cocok.</td></tr>}
              {shown.map((r) => (
                <tr key={r.nim}>
                  <td><b style={{ fontWeight: 500 }}>{r.nama}</b></td>
                  <td className="mono">{r.nim}</td>
                  <td>{r.prodi}</td>
                  <td>{r.kelas}</td>
                  <td>{r.industri}</td>
                  <td>{r.kota}</td>
                  <td>{r.pembimbing}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="pager">
          <span>{from}–{to} dari {filtered.length}</span>
          {size > 0 && pages > 1 && (
            <div className="pager-btns">
              <button className="btn btn--sm" aria-label="Sebelumnya" disabled={current <= 1} onClick={() => setPage(current - 1)}><ChevronLeft size={14} /></button>
              {Array.from({ length: pages }, (_, i) => i + 1).map((n) => (
                <button key={n} className="btn btn--sm" aria-current={n === current} onClick={() => setPage(n)}>{n}</button>
              ))}
              <button className="btn btn--sm" aria-label="Berikutnya" disabled={current >= pages} onClick={() => setPage(current + 1)}><ChevronRight size={14} /></button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Jadwal seminar ───────────────────────────────────────────────────────────
export function Seminar() {
  const data = usePmiData();
  const list = useMemo(() => [...data.kelompok].sort((a, b) => a.tanggal.localeCompare(b.tanggal)), [data]);

  const detail = (k: (typeof list)[number]) => ({
    d: k.tanggal ? new Date(k.tanggal + "T00:00:00") : null,
    anggota: data.mahasiswa.filter((m) => k.mahasiswaIds.includes(m.id)).map((m) => m.nama),
    pembimbing: data.pembimbing.find((p) => p.id === k.pembimbingId)?.nama ?? "-",
  });

  function exportCsv() {
    downloadCsv("jadwal-seminar.csv", [
      ["Kelompok", "Tanggal", "Hari", "Waktu", "Ruang", "Anggota", "Pembimbing"],
      ...list.map((k) => {
        const { d, anggota, pembimbing } = detail(k);
        return [k.nama, k.tanggal, d ? HARI[d.getDay()] : "", k.waktu, k.ruang, anggota.join("; "), pembimbing];
      }),
    ]);
  }

  return (
    <div className="page">
      <PageHead title="Jadwal Seminar" lead="Seminar hasil magang per kelompok.">
        {list.length > 0 && <button className="btn btn--sm" onClick={exportCsv}><Download size={14} /> CSV</button>}
      </PageHead>

      {list.length === 0 ? (
        <div className="card empty">Belum ada jadwal seminar. Admin dapat menambahkannya lewat panel Admin.</div>
      ) : (
        <div className="seminars">
          {list.map((k) => {
            const { d, anggota, pembimbing } = detail(k);
            return (
              <article className="seminar" key={k.id}>
                <div className="seminar-date">
                  <b>{d ? `${d.getDate()} ${BULAN[d.getMonth()]} ${d.getFullYear()}` : "Tanggal belum ditentukan"}</b>
                  <span className="mono">{d ? HARI[d.getDay()] : ""}</span>
                </div>
                <dl>
                  <dt>Kelompok</dt><dd>{k.nama}</dd>
                  <dt>Waktu</dt><dd>{k.waktu || "-"}</dd>
                  <dt>Ruang</dt><dd>{k.ruang || "-"}</dd>
                  <dt>Pembimbing</dt><dd>{pembimbing}</dd>
                  <dt>Anggota</dt><dd>{anggota.join(", ") || "-"}</dd>
                </dl>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}