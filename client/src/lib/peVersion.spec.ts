import { describe, expect, it } from 'vitest';
import { extractFixedFileVersion, readPeExeVersion } from './peVersion';

function buildMinimalPeWithVersion(
  major: number,
  minor: number,
  patch: number,
  build = 0,
): Uint8Array {
  const rsrcOffset = 0x200;
  const rsrcSize = 64;
  const buf = new Uint8Array(rsrcOffset + rsrcSize);
  const view = new DataView(buf.buffer);

  // DOS header "MZ" + e_lfanew = 0x80
  view.setUint16(0, 0x5a4d, true);
  view.setUint32(0x3c, 0x80, true);

  // PE header at 0x80
  view.setUint32(0x80, 0x00004550, true);
  view.setUint16(0x80 + 6, 1, true); // NumberOfSections = 1
  view.setUint16(0x80 + 20, 0, true); // SizeOfOptionalHeader = 0

  // Section header ".rsrc" at 0x80 + 24
  const secOff = 0x80 + 24;
  const secName = '.rsrc';
  for (let i = 0; i < secName.length; i += 1) {
    buf[secOff + i] = secName.charCodeAt(i);
  }
  view.setUint32(secOff + 16, rsrcSize, true); // SizeOfRawData
  view.setUint32(secOff + 20, rsrcOffset, true); // PointerToRawData

  // VS_FIXEDFILEINFO inside .rsrc
  const fiOff = rsrcOffset + 12;
  view.setUint32(fiOff, 0xfeef04bd, true);
  view.setUint32(fiOff + 4, 0x00010000, true);
  view.setUint32(fiOff + 8, ((major & 0xffff) << 16) | (minor & 0xffff), true);
  view.setUint32(fiOff + 12, ((patch & 0xffff) << 16) | (build & 0xffff), true);

  return buf;
}

describe('peVersion', () => {
  it('reads major.minor.patch from synthetic PE .rsrc VS_FIXEDFILEINFO', async () => {
    const bytes = buildMinimalPeWithVersion(2, 1, 25, 22486);
    const blob = new Blob([bytes.buffer as ArrayBuffer]);
    await expect(readPeExeVersion(blob)).resolves.toBe('2.1.25');
  });

  it('returns empty string for non-PE files', async () => {
    const blob = new Blob(['not an exe file']);
    await expect(readPeExeVersion(blob)).resolves.toBe('');
  });

  it('extracts version directly from raw buffer', () => {
    const bytes = buildMinimalPeWithVersion(2, 0, 72, 100);
    expect(extractFixedFileVersion(bytes.buffer as ArrayBuffer)).toBe('2.0.72');
  });
});
