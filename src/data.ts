import { useEffect, useState } from "react";
import { fetchRemotePmiData } from "./api";
import seed from "./seed.json";
export type Prodi = "TI" | "SIKC";
export type Industri = { id: string; nama: string; alamat: string; kota: string; kontak: string; telepon: string; kuota: number; tipe: "eksisting" | "baru"; lat: number; lng: number };
export type Mahasiswa = { id: string; nama: string; nim: string; kelas: string; prodi: Prodi; industriId: string; pembimbingId: string; status: "diterima" | "proses" };
export type Pembimbing = { id: string; nama: string; nidn: string; prodi: Prodi };
export type KelompokSeminar = { id: string; nama: string; tanggal: string; waktu: string; ruang: string; mahasiswaIds: string[]; pembimbingId: string };
export type PmiData = { industri: Industri[]; mahasiswa: Mahasiswa[]; pembimbing: Pembimbing[]; kelompok: KelompokSeminar[] };

export const PRODI_LABEL: Record<Prodi, string> = { TI: "D3 TI", SIKC: "D4 SIKC" };

// Salinan terakhir dari server, supaya situs tetap tampil saat offline / database mati.
const CACHE_KEY = "pmi_data_cache_v1";

export const genId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

const seedData = (): PmiData => structuredClone(seed) as PmiData;

const normalize = (d: Partial<PmiData>): PmiData => ({
  industri: d.industri ?? [],
  mahasiswa: d.mahasiswa ?? [],
  pembimbing: d.pembimbing ?? [],
  kelompok: d.kelompok ?? [],
});

function writeCache(data: PmiData) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(data));
  } catch {
    /* storage full or blocked */
  }
}

/** Tampil seketika: salinan terakhir dari server, atau data contoh bila belum pernah ada. */
export function cachedPmiData(): PmiData {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (raw) return normalize(JSON.parse(raw));
  } catch {
    /* corrupt cache: use seed */
  }
  return seedData();
}

export interface LoadedPmiData {
  data: PmiData;
  storage: "turso" | "none" | "offline";
}

/** Sumber kebenaran adalah database (Turso). Bila tidak tersedia, pakai salinan terakhir / data contoh. */
export async function fetchPmiData(): Promise<LoadedPmiData> {
  try {
    const r = await fetchRemotePmiData();
    if (r.data) {
      const data = normalize(r.data);
      writeCache(data);
      return { data, storage: "turso" };
    }
    return { data: cachedPmiData(), storage: "none" };
  } catch {
    return { data: cachedPmiData(), storage: "offline" };
  }
}

/** Data PMI untuk tampilan publik: langsung tampil dari cache, lalu diperbarui dari server. */
export function usePmiData(): PmiData {
  const [data, setData] = useState<PmiData>(cachedPmiData);
  useEffect(() => {
    let alive = true;
    fetchPmiData().then((r) => alive && setData(r.data));
    return () => { alive = false; };
  }, []);
  return data;
}
