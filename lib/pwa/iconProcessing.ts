import sharp from "sharp";

// File sizes are optimization targets. Detailed artwork may exceed them.
export async function optimizeIconPng(input: Buffer, size: number): Promise<Buffer> {
  const lossless = await sharp(input).png({ compressionLevel: 9, adaptiveFiltering: true }).toBuffer();
  const target = (size >= 512 ? 150 : 40) * 1024;
  if (lossless.length <= target) return lossless;
  try {
    const indexed = await sharp(lossless).png({
      palette: true, colours: 256, quality: 90, compressionLevel: 9, adaptiveFiltering: true,
    }).toBuffer();
    return indexed.length < lossless.length ? indexed : lossless;
  } catch {
    return lossless;
  }
}

export async function renderPwaIconPng(input: {
  sourceBytes: Buffer;
  size: number;
  maskable: boolean;
}): Promise<Buffer> {
  const { sourceBytes, size, maskable } = input;
  const image = sharp(sourceBytes, { density: 512, animated: false, failOn: "none" }).rotate();
  let png: Buffer;
  if (maskable) {
    // A square with this width fits inside the central circle of radius 40%.
    const inner = Math.max(1, Math.floor(size * 0.56));
    const artwork = await image.resize(inner, inner, { fit: "cover", position: "center" })
      .flatten({ background: "#ffffff" }).png().toBuffer();
    png = await sharp({ create: { width: size, height: size, channels: 3, background: "#ffffff" } })
      .composite([{ input: artwork, gravity: "centre" }]).png().toBuffer();
  } else {
    png = await image.resize(size, size, { fit: "cover", position: "center" }).png().toBuffer();
  }
  return optimizeIconPng(png, size);
}
