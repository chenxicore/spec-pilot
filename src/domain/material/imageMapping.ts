export function isRasterImage(mimeType?: string) {
  return ["image/jpeg", "image/png", "image/webp"].includes(mimeType || "");
}
