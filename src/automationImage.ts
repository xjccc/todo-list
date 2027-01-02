export interface ImageRejection {
  profileId: string;
  model: string;
  revision: number;
  message: string;
}

// Check the encoded dimensions before decoding. A small screenshot file may
// still decompress to hundreds of megapixels.
function dimensions(bytes: DataView, type: string): [number, number] {
  const tag = (offset: number) => bytes.getUint32(offset);
  if (type === "image/png" && tag(0) === 0x89504e47 && tag(4) === 0x0d0a1a0a && tag(12) === 0x49484452)
    return [tag(16), tag(20)];

  if (type === "image/jpeg" && bytes.getUint16(0) === 0xffd8) {
    let pos = 2;
    while (pos + 9 <= bytes.byteLength && bytes.getUint8(pos++) === 0xff) {
      while (bytes.getUint8(pos) === 0xff) pos++;
      const marker = bytes.getUint8(pos++);
      const size = bytes.getUint16(pos);
      if (size < 2 || pos + size > bytes.byteLength || marker === 0xda || marker === 0xd9) break;
      if ([0xc0, 0xc1, 0xc2].includes(marker) && size >= 8)
        return [bytes.getUint16(pos + 5), bytes.getUint16(pos + 3)];
      pos += size;
    }
  }

  if (type === "image/webp" && tag(0) === 0x52494646 && tag(8) === 0x57454250) {
    const little = (offset: number) => bytes.getUint32(offset, true);
    switch (tag(12)) {
      case 0x56503820: // VP8
        return [bytes.getUint16(26, true) & 0x3fff, bytes.getUint16(28, true) & 0x3fff];
      case 0x5650384c: // VP8L
        return [(little(21) & 0x3fff) + 1, ((little(21) >>> 14) & 0x3fff) + 1];
      case 0x56503858: // VP8X
        return [(little(24) & 0xffffff) + 1, (little(26) >>> 8) + 1];
    }
  }
  throw Error("无法识别图片格式");
}

function checkSize(width: number, height: number) {
  if (!width || !height || width > 16384 || height > 16384 || width * height > 16_777_216)
    throw "图片分辨率过大或无效，请裁剪后重试。";
}

export async function readAutomationImage(file: File): Promise<string> {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type))
    throw "仅支持 PNG、JPEG 或 WebP 图片。";
  if (file.size > 8 * 1024 * 1024) throw "图片不能超过 8 MB，请压缩后重试。";
  const size = dimensions(new DataView(await file.arrayBuffer()), file.type);
  checkSize(...size);
  const bitmap = await createImageBitmap(file);
  try {
    checkSize(bitmap.width, bitmap.height);
    const scale = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw Error("无法创建画布");
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    // Re-encode only the displayed pixels, never file metadata or its path.
    const png = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/png"));
    if (!png) throw Error("无法转换图片");
    if (png.size > 4 * 1024 * 1024) throw "转换后的图片超过 4 MB，请裁剪后重试。";
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject();
      reader.onerror = reader.onabort = () => reject();
      reader.readAsDataURL(png);
    });
  } finally {
    bitmap.close();
  }
}
