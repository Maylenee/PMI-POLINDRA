"""PMI data (industri, mahasiswa, pembimbing, kelompok) in Turso + text builder for the RAG sync."""

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from . import _db

KINDS = ("industri", "mahasiswa", "pembimbing", "kelompok")
SEED_FILE = Path(__file__).parent / "_data" / "pmi_seed.json"
VERSION_KEY = "data_version"
MAX_ROWS = 5000


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def _seed() -> dict:
    try:
        d = json.loads(SEED_FILE.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        d = {}
    return {k: d.get(k, []) for k in KINDS}


def _clean_row(row: Any) -> dict:
    if not isinstance(row, dict) or not str(row.get("id") or "").strip():
        raise ValueError("Baris data tidak valid (id wajib ada).")
    if len(json.dumps(row)) > 20_000:
        raise ValueError("Baris data terlalu besar.")
    return row


def _check_kind(kind: Any) -> str:
    if kind not in KINDS:
        raise ValueError(f"Jenis data tidak dikenal: {kind!r}")
    return kind


async def load() -> dict:
    """All collections. Seeds the database once (first ever read) from _data/pmi_seed.json."""
    if await _db.meta_get("data_seeded") is None:
        count = (await _db.query("SELECT COUNT(*) FROM pmi_records"))[0][0]
        stmts: list[tuple[str, list]] = []
        if count == 0:
            ts = now()
            for kind, rows in _seed().items():
                for r in rows:
                    stmts.append(("INSERT OR IGNORE INTO pmi_records (kind, id, data, updated_at) VALUES (?, ?, ?, ?)",
                                  [kind, str(r["id"]), json.dumps(r, ensure_ascii=False), ts]))
            stmts.append(_db.meta_set_stmt(VERSION_KEY, ts))
        stmts.append(_db.meta_set_stmt("data_seeded", "1"))
        await _db.transaction(stmts)

    out: dict[str, list] = {k: [] for k in KINDS}
    for kind, data in await _db.query("SELECT kind, data FROM pmi_records ORDER BY rowid"):
        if kind in out:
            out[kind].append(json.loads(data))
    return out


async def version() -> str:
    return await _db.meta_get(VERSION_KEY) or ""


async def upsert(kind: Any, row: Any) -> None:
    kind, row = _check_kind(kind), _clean_row(row)
    ts = now()
    await _db.transaction([
        ("INSERT INTO pmi_records (kind, id, data, updated_at) VALUES (?, ?, ?, ?) "
         "ON CONFLICT(kind, id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at",
         [kind, str(row["id"]), json.dumps(row, ensure_ascii=False), ts]),
        _db.meta_set_stmt(VERSION_KEY, ts),
    ])


async def delete(kind: Any, row_id: Any) -> None:
    kind = _check_kind(kind)
    await _db.transaction([
        ("DELETE FROM pmi_records WHERE kind = ? AND id = ?", [kind, str(row_id)]),
        _db.meta_set_stmt(VERSION_KEY, now()),
    ])


async def replace_all(data: Any) -> None:
    """Replace everything (JSON import)."""
    if not isinstance(data, dict):
        raise ValueError("Format data tidak valid.")
    ts = now()
    stmts: list[tuple[str, list]] = [("DELETE FROM pmi_records", [])]
    total = 0
    for kind in KINDS:
        rows = data.get(kind) or []
        if not isinstance(rows, list):
            raise ValueError(f"'{kind}' harus berupa daftar.")
        for r in rows:
            r = _clean_row(r)
            total += 1
            stmts.append(("INSERT OR REPLACE INTO pmi_records (kind, id, data, updated_at) VALUES (?, ?, ?, ?)",
                          [kind, str(r["id"]), json.dumps(r, ensure_ascii=False), ts]))
    if total > MAX_ROWS:
        raise ValueError("Data terlalu banyak.")
    stmts += [_db.meta_set_stmt(VERSION_KEY, ts), _db.meta_set_stmt("data_seeded", "1")]
    await _db.transaction(stmts)


# ── Text for the RAG knowledge base ──────────────────────────────────────────

PRODI = {"TI": "D3 Teknik Informatika", "SIKC": "D4 Sistem Informasi Kota Cerdas"}


def _name(rows: list[dict], rid: Any) -> str:
    return next((r.get("nama", "-") for r in rows if r.get("id") == rid), "-")


def _group(title: str, lines: list[str], per: int, page: int) -> list[dict]:
    return [
        {"page": page, "text": f"{title}\n" + "\n".join(lines[i:i + per])}
        for i in range(0, len(lines), per)
    ]


def build_chunks(d: dict) -> list[dict]:
    """Readable Indonesian text, grouped so each chunk stays about one topic.

    page = section number: 1 industri, 2 pembimbing, 3 mahasiswa, 4 seminar.
    """
    ind, mhs, pem, kel = d["industri"], d["mahasiswa"], d["pembimbing"], d["kelompok"]
    diterima = sum(1 for m in mhs if m.get("status") == "diterima")
    chunks = [{"page": 1, "text": (
        "Ringkasan data PMI (Program Magang Industri) Politeknik Negeri Indramayu: "
        f"{len(ind)} industri mitra, {len(mhs)} mahasiswa peserta ({diterima} diterima, {len(mhs) - diterima} masih proses), "
        f"{len(pem)} dosen pembimbing, {len(kel)} kelompok seminar, total kuota magang {sum(int(i.get('kuota') or 0) for i in ind)}."
    )}]

    lines = []
    for i in ind:
        peserta = [m.get("nama", "") for m in mhs if m.get("industriId") == i.get("id")]
        lines.append(
            f"- Industri {i.get('nama')} ({i.get('tipe', '-')}), {i.get('alamat', '')}, {i.get('kota', '')}. "
            f"Kontak: {i.get('kontak', '-')} ({i.get('telepon', '-')}). Kuota {i.get('kuota', 0)}, terisi {len(peserta)}. "
            f"Peserta: {', '.join(peserta) or 'belum ada'}."
        )
    chunks += _group("DAFTAR INDUSTRI MITRA PMI", lines, 4, 1)

    lines = []
    for p in pem:
        bimbing = [m for m in mhs if m.get("pembimbingId") == p.get("id")]
        daftar = "; ".join(f"{m.get('nama')} ({m.get('nim')}, {_name(ind, m.get('industriId'))})" for m in bimbing)
        lines.append(f"- Dosen pembimbing {p.get('nama')} (NIDN {p.get('nidn', '-')}, {PRODI.get(p.get('prodi'), p.get('prodi', '-'))}) "
                     f"membimbing {len(bimbing)} mahasiswa: {daftar or 'belum ada'}.")
    chunks += _group("DAFTAR DOSEN PEMBIMBING PMI", lines, 3, 2)

    lines = [
        f"- Mahasiswa {m.get('nama')}, NIM {m.get('nim')}, kelas {m.get('kelas') or '-'}, {PRODI.get(m.get('prodi'), m.get('prodi', '-'))}, "
        f"magang di {_name(ind, m.get('industriId'))}, pembimbing {_name(pem, m.get('pembimbingId'))}, status {m.get('status', '-')}."
        for m in mhs
    ]
    chunks += _group("DAFTAR MAHASISWA PESERTA PMI", lines, 8, 3)

    lines = []
    for k in kel:
        anggota = [m.get("nama", "") for m in mhs if m.get("id") in (k.get("mahasiswaIds") or [])]
        lines.append(f"- {k.get('nama')}: tanggal {k.get('tanggal') or 'belum ditentukan'}, waktu {k.get('waktu') or '-'}, "
                     f"ruang {k.get('ruang') or '-'}, pembimbing {_name(pem, k.get('pembimbingId'))}. Anggota: {', '.join(anggota) or '-'}.")
    chunks += _group("JADWAL SEMINAR HASIL MAGANG PMI", lines, 3, 4)
    return chunks
