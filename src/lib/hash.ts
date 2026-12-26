export async function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Could not read file."));
    reader.readAsDataURL(file);
  });
}

export function triggerPdfDownload(bytes: Uint8Array, filename: string): void {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export function createSamplePhotoDataUrl(label: string, accent = "#059669"): string {
  const safe = label.replace(/[<>&"']/g, "").slice(0, 32);
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" viewBox="0 0 320 200">' +
    '<rect width="320" height="200" fill="#0f172a"/>' +
    '<rect x="14" y="14" width="292" height="172" rx="12" fill="#1e293b" stroke="' + accent + '" stroke-width="2"/>' +
    '<text x="160" y="92" text-anchor="middle" fill="#f8fafc" font-family="sans-serif" font-size="16" font-weight="bold">ScopeLock Photo Proof</text>' +
    '<text x="160" y="122" text-anchor="middle" fill="#94a3b8" font-family="sans-serif" font-size="13">' + safe + "</text>" +
    "</svg>";
  return "data:image/svg+xml;base64," + btoa(svg);
}
