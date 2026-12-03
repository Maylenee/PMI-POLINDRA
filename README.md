# PMI Polindra

Asisten Program Magang Industri Politeknik Negeri Indramayu. React + Vite di depan, EdgeOne Makers (OpenAI Agents SDK, Python) di belakang, dengan RAG berbasis vektor.

## Struktur

```
agents/                    runtime EdgeOne Makers
  chat/index.py            POST /chat        chat streaming (SSE)
  stop/index.py            POST /stop        hentikan jawaban
  rag-stats/index.py       POST /rag-stats   daftar dokumen + statistik (publik)
  pmi-data/index.py        POST /pmi-data    data PMI di Turso (baca publik, tulis admin)
  rag-admin/index.py       POST /rag-admin   picu RAG dari admin: sinkron data, unggah, hapus, re-embed
  admin-login/index.py     POST /admin-login login diverifikasi di server, balikan token bertanda tangan
  _db.py                   klien Turso (HTTP pipeline) + skema
  _pmi.py                  CRUD data PMI + penyusun teks untuk RAG
  _auth.py                 token admin (HMAC) dari ADMIN_USERNAME / ADMIN_PASSWORD
  _rag.py                  embedding, chunking, penyimpanan, retrieve, ingest
  _agent.py                model, prompt, tool retrieve, streaming
  _data/                   indeks RAG hasil build + pmi_seed.json (cadangan & data awal)
cloud-functions/history/   POST /history     pulihkan percakapan
public/prepare-rag/        PDF sumber + skrip pembangun indeks
src/                       frontend (App, api, data, styles.css, 3 komponen)
```

## Database (Turso)

Isi di `.env` (atau environment EdgeOne), lalu deploy ulang:

```
TURSO_DATABASE_URL=libsql://nama-db-org.turso.io
TURSO_AUTH_TOKEN=...
ADMIN_USERNAME=admin
ADMIN_PASSWORD=...        # wajib; tanpa ini login admin ditolak
```

Tabel dibuat otomatis saat pertama dipakai: `pmi_records`, `rag_docs`, `rag_chunks`, `meta`.
Pemakaian pertama mengisi data contoh (`src/seed.json`) dan mengimpor dokumen RAG bawaan build, masing-masing sekali.
Tanpa Turso, situs publik tetap jalan dari data contoh dan berkas bawaan build, tetapi panel admin tidak bisa menyimpan.

## Menjalankan

```
cp .env.example .env        # isi AI_GATEWAY_*, TURSO_*, ADMIN_*
npm install                 # wajib dulu, kalau tidak `npx` akan menawarkan memasang vite
pip install -r public/prepare-rag/requirements.txt
npm run prepare-rag         # bangun indeks bawaan dari public/prepare-rag/files/*.pdf
npm run dev:agents          # backend + proxy frontend (edgeone makers dev)
npm run dev                 # frontend saja, bila perlu
```

`npm run build` menjalankan `prepare-rag` lalu `vite build`.

## Mengelola RAG dari panel Admin

Menu **Basis pengetahuan**:

- **Sinkronkan data PMI**: menulis ulang dokumen `pmi-data` dari data industri, mahasiswa, pembimbing, dan seminar terbaru. Lencana menunjukkan apakah data sudah berubah sejak sinkron terakhir.
- **Unggah dokumen**: PDF, TXT, atau MD (maks 8 MB). Nama file sama menggantikan dokumen lama.
- **Hapus** dokumen, **Bangun ulang embedding** (mis. setelah `AI_GATEWAY_*` diisi), **Muat dokumen bawaan** (impor ulang dari `agents/_data`).

Tanpa kunci gateway, embedding memakai mode lokal (offline, kualitas lebih rendah).

## Catatan

- Login admin diverifikasi di server; token berlaku 12 jam dan hangus bila `ADMIN_PASSWORD` diganti.
- Data publik (industri, mahasiswa, pembimbing, seminar) dibaca dari Turso. Browser menyimpan salinan terakhir sebagai cadangan offline.
- Dokumen `pmi-data.pdf` bawaan memakai id yang sama dengan hasil sinkron, jadi sinkron menggantikannya dengan data terbaru.
