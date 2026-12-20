/**
 * Reads the `major.minor.patch` version from a Windows PE executable's
 * `.rsrc` section (`VS_FIXEDFILEINFO`) without loading the entire file into memory.
 */
export async function readPeExeVersion(file: Blob): Promise<string> {
  try {
    const headerBuf = await file
      .slice(0, Math.min(file.size, 65536))
      .arrayBuffer();
    const header = new DataView(headerBuf);
    if (header.byteLength < 64) return '';
    // DOS header magic "MZ"
    if (header.getUint16(0, true) !== 0x5a4d) return '';

    const peOffset = header.getUint32(0x3c, true);
    if (peOffset + 24 > header.byteLength) return '';
    // PE signature "PE\0\0"
    if (header.getUint32(peOffset, true) !== 0x00004550) return '';

    const numSections = header.getUint16(peOffset + 6, true);
    const optHeaderSize = header.getUint16(peOffset + 20, true);
    const sectionsOffset = peOffset + 24 + optHeaderSize;

    let rsrcRawOffset = 0;
    let rsrcRawSize = 0;

    for (let i = 0; i < numSections; i += 1) {
      const off = sectionsOffset + i * 40;
      if (off + 40 > header.byteLength) break;
      let name = '';
      for (let c = 0; c < 8; c += 1) {
        const byte = header.getUint8(off + c);
        if (byte === 0) break;
        name += String.fromCharCode(byte);
      }
      if (name === '.rsrc') {
        rsrcRawSize = header.getUint32(off + 16, true);
        rsrcRawOffset = header.getUint32(off + 20, true);
        break;
      }
    }

    if (!rsrcRawOffset || !rsrcRawSize) return '';
    // Cap read to 8 MB to stay safe on huge resource sections
    const readSize = Math.min(rsrcRawSize, 8 * 1024 * 1024);
    if (rsrcRawOffset + readSize > file.size) return '';

    const rsrcBuf = await file
      .slice(rsrcRawOffset, rsrcRawOffset + readSize)
      .arrayBuffer();
    return extractFixedFileVersion(rsrcBuf);
  } catch {
    return '';
  }
}

export function extractFixedFileVersion(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  const view = new DataView(buf);
  const limit = bytes.length - 16;
  // VS_FIXEDFILEINFO signature 0xFEEF04BD (little-endian: BD 04 EF FE)
  for (let i = 0; i <= limit; i += 1) {
    if (
      bytes[i] === 0xbd &&
      bytes[i + 1] === 0x04 &&
      bytes[i + 2] === 0xef &&
      bytes[i + 3] === 0xfe
    ) {
      const ms = view.getUint32(i + 8, true);
      const ls = view.getUint32(i + 12, true);
      const major = (ms >>> 16) & 0xffff;
      const minor = ms & 0xffff;
      const patch = (ls >>> 16) & 0xffff;
      if (major > 0 || minor > 0 || patch > 0) {
        return `${major}.${minor}.${patch}`;
      }
    }
  }
  return '';
}
