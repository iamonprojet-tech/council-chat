const labels: Record<string, string> = {
  "application/pdf": "PDF",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "Word",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "Excel",
  "text/csv": "CSV",
  "text/plain": "Texte",
  "text/markdown": "Texte",
  "text/html": "Page web",
  "video/mp4": "Vidéo",
  "video/webm": "Vidéo",
};

export function fileTypeLabel(mime: string): string {
  return labels[mime] ?? (mime.startsWith("image/") ? "Image" : "Fichier");
}
