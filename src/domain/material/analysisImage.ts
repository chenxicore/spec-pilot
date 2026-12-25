export const ANALYSIS_IMAGE_MAX_BYTES = 8 * 1024 * 1024;
export const ANALYSIS_IMAGE_MAX_COUNT = 4;

export function analysisImageMimeType(name: string, mimeType = "") {
  const extension = name.toLowerCase().match(/\.(png|jpe?g|webp)$/)?.[1];
  const expected = extension === "png" ? "image/png" : extension === "jpg" || extension === "jpeg" ? "image/jpeg" : extension === "webp" ? "image/webp" : undefined;
  return expected && (!mimeType || mimeType === "application/octet-stream" || mimeType === expected) ? expected : undefined;
}

export function validateAnalysisImage(name: string, mimeType: string | undefined, bytes: Buffer) {
  const resolvedMimeType = analysisImageMimeType(name, mimeType);
  if (!resolvedMimeType || !bytes.length || bytes.length > ANALYSIS_IMAGE_MAX_BYTES) return undefined;
  const valid = resolvedMimeType === "image/png"
    ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    : resolvedMimeType === "image/jpeg"
      ? bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
      : bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
  return valid ? { bytes, mimeType: resolvedMimeType } : undefined;
}

export function decodeAnalysisImage(name: string, mimeType: string | undefined, base64: string | undefined) {
  if (!base64 || base64.length > 4 * Math.ceil(ANALYSIS_IMAGE_MAX_BYTES / 3) || base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return undefined;
  return validateAnalysisImage(name, mimeType, Buffer.from(base64, "base64"));
}
