#!/usr/bin/env python3
"""Build the RAG knowledge base from the PDFs in ./files/.

    pip install -r public/prepare-rag/requirements.txt   # pypdf (+ openai for API embeddings)
    python3 public/prepare-rag/prepare_rag_data.py

For every PDF: extract text per page -> chunk -> embed -> write
agents/_data/rag_doc_<docId>.json, plus a manifest agents/_data/rag_index.json.
agents/_data/ is wiped and rebuilt on each run, so nothing is duplicated.
This is the bundled fallback. With Turso configured, the admin panel manages the live knowledge base
(the bundled documents are imported into Turso once, on first use).

Embeddings use the OpenAI-compatible gateway when AI_GATEWAY_API_KEY and
AI_GATEWAY_BASE_URL are set, otherwise the local hashing embedder (offline).
The core logic lives in agents/_rag.py and is loaded by path here, because the
pip package `agents` shadows the project's agents/ folder.
"""

import asyncio
import importlib.util
import shutil
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
FILES_DIR = Path(__file__).resolve().parent / "files"

spec = importlib.util.spec_from_file_location("rag_core", ROOT / "agents" / "_rag.py")
rag = importlib.util.module_from_spec(spec)
sys.modules["rag_core"] = rag
spec.loader.exec_module(rag)

try:
    from dotenv import load_dotenv
    load_dotenv(ROOT / ".env")
except ImportError:
    pass


def read_pdf(path: Path) -> dict[int, str]:
    return rag.read_pdf_bytes(path.read_bytes())


async def main() -> None:
    pdfs = sorted(FILES_DIR.glob("*.pdf"))
    if not pdfs:
        sys.exit(f"No PDF files in {FILES_DIR}")

    if rag.DATA_DIR.exists():
        shutil.rmtree(rag.DATA_DIR)
    rag.DATA_DIR.mkdir(parents=True)
    # Seed for the first database fill (read by agents/_pmi.py).
    shutil.copyfile(ROOT / "src" / "seed.json", rag.DATA_DIR / "pmi_seed.json")

    index, seen = [], set()
    for pdf in pdfs:
        doc_id = rag.doc_id_for(pdf.stem)
        if doc_id in seen:
            doc_id += f"_{len(seen)}"
        seen.add(doc_id)

        pages = read_pdf(pdf)
        chunks = [c for n, t in pages.items() for c in rag.chunk_text(t, n)]
        if not chunks:
            print(f"- {pdf.name}: no extractable text, skipped")
            continue

        vectors, embedder = await rag.embed_texts([c["text"] for c in chunks])
        rag.write_blob(rag.DOC_KEY + doc_id, {
            "docId": doc_id,
            "doc_name": pdf.stem,
            "dim": len(vectors[0]),
            "embedder": embedder,
            "chunks": [
                {"id": f"{doc_id}-{i}", "page": c["page"], "text": c["text"], "embedding": vectors[i]}
                for i, c in enumerate(chunks)
            ],
        })
        index.append({
            "docId": doc_id,
            "doc_name": pdf.stem,
            "pages": len(pages),
            "chunks": len(chunks),
            "dim": len(vectors[0]),
            "embedder": embedder,
            "bytes": pdf.stat().st_size,
        })
        print(f"- {pdf.name}: {len(pages)} pages, {len(chunks)} chunks ({embedder} embeddings)")

    rag.write_blob(rag.INDEX_KEY, {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "documents": index,
    })
    print(f"Done: {len(index)} documents -> {rag.DATA_DIR.relative_to(ROOT)}")


if __name__ == "__main__":
    asyncio.run(main())
