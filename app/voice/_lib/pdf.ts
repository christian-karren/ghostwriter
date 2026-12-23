"use client";

type PdfTextItem = { str?: string; hasEOL?: boolean };

const BASE = process.env.NEXT_PUBLIC_BASE_PATH || "";

export async function extractPdfText(file: File): Promise<string> {
  const pdfjsLib = await import("pdfjs-dist");
  pdfjsLib.GlobalWorkerOptions.workerSrc = `${BASE}/pdf.worker.min.mjs`;

  const buffer = await file.arrayBuffer();
  const doc = await pdfjsLib.getDocument({ data: buffer }).promise;

  try {
    const pages: string[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const textContent = await page.getTextContent();
      const pageText = (textContent.items as PdfTextItem[])
        .map((item) => {
          if (typeof item.str !== "string") return "";
          return item.hasEOL ? `${item.str}\n` : `${item.str} `;
        })
        .join("")
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
      if (pageText) pages.push(pageText);
    }

    if (doc.numPages && !pages.length) {
      throw new Error("This PDF has no readable text. If it is scanned, extract its text before importing.");
    }
    return pages.join("\n\n");
  } finally {
    await doc.cleanup().catch(() => {});
    await doc.destroy().catch(() => {});
  }
}

export function isPdfFile(file: File): boolean {
  if (file.type === "application/pdf") return true;
  return /\.pdf$/i.test(file.name);
}
