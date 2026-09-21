import sharp from "sharp";
import { SpecialtyError } from "./specialty-contract";
export async function normalizePhoto(file: File): Promise<Buffer> {
  if (file.size > 5 * 1024 * 1024)
    throw new SpecialtyError(413, "Use a photo no larger than 5 MB");
  if (
    file.size < 1 ||
    !["image/jpeg", "image/png", "image/webp"].includes(file.type)
  )
    throw new SpecialtyError(422, "Choose a JPG, PNG or WebP photo");
  try {
    return await sharp(Buffer.from(await file.arrayBuffer()), {
      limitInputPixels: 40_000_000,
    })
      .rotate()
      .resize({
        width: 2048,
        height: 2048,
        fit: "inside",
        withoutEnlargement: true,
      })
      .jpeg({ quality: 85 })
      .toBuffer();
  } catch {
    throw new SpecialtyError(422, "This image could not be read");
  }
}
