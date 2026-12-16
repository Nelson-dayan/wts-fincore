"use client";

import {
  MAX_IMAGE_UPLOAD_BYTES,
  validateImageMagicBytes,
  validateUploadFilename,
} from "@/lib/security/image-upload-validation";

/**
 * Read and strictly validate an image file as a PDF-safe data URL (JPEG / PNG / GIF).
 * Rejects invalid filenames, traversal sequences, oversized files, non-image magic bytes,
 * and polyglot payloads. WebP/SVG are rasterized to PNG; failures throw rather than falling back.
 */
export async function readFileAsPdfSafeDataUrl(file: File): Promise<string> {
  const nameCheck = validateUploadFilename(file.name);
  if (!nameCheck.valid) {
    throw new Error(nameCheck.error || "Invalid filename.");
  }

  if (file.size <= 0 || file.size > MAX_IMAGE_UPLOAD_BYTES) {
    throw new Error("File size must be between 1 byte and 2MB.");
  }

  const ext = file.name.trim().split(".").pop()?.toLowerCase() ?? "";

  if (ext === "svg") {
    const svgText = await file.text();
    const lower = svgText.toLowerCase();
    if (
      !lower.includes("<svg") ||
      lower.includes("<script") ||
      lower.includes("javascript:") ||
      /\son[a-z]+\s*=/i.test(svgText)
    ) {
      throw new Error("Unsafe or invalid SVG file.");
    }
    const svgDataUrl = `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svgText)))}`;
    return await rasterizeImageDataUrlToPng(svgDataUrl);
  }

  // Validate actual magic bytes for raster formats
  const headerBuffer = await file.slice(0, 4096).arrayBuffer();
  const magicCheck = validateImageMagicBytes(new Uint8Array(headerBuffer));
  if (!magicCheck.valid || !magicCheck.detectedMime) {
    throw new Error(magicCheck.error || "Invalid image file content.");
  }

  const raw = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("Failed to read file"));
    reader.readAsDataURL(file);
  });

  if (
    magicCheck.detectedMime === "image/jpeg" ||
    magicCheck.detectedMime === "image/png" ||
    magicCheck.detectedMime === "image/gif"
  ) {
    return raw;
  }

  // WebP -> rasterize to PNG
  return await rasterizeImageDataUrlToPng(raw);
}

async function rasterizeImageDataUrlToPng(dataUrl: string): Promise<string> {
  const img = new Image();
  img.decoding = "async";
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("Could not load image for PDF. Try PNG or JPEG."));
    img.src = dataUrl;
  });

  const maxW = 2048;
  const maxH = 2048;
  let w = img.naturalWidth || img.width;
  let h = img.naturalHeight || img.height;
  if (w <= 0 || h <= 0) {
    throw new Error("Invalid image dimensions");
  }
  const scale = Math.min(1, maxW / w, maxH / h);
  w = Math.max(1, Math.round(w * scale));
  h = Math.max(1, Math.round(h * scale));

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Could not prepare image for PDF");
  }
  ctx.drawImage(img, 0, 0, w, h);
  return canvas.toDataURL("image/png");
}
