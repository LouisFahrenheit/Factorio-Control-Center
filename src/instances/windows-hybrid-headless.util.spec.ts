import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  parseFactorioExeVersionOutput,
  parseSteamLibraryFoldersVdf,
  readBaseDataVersion,
} from './windows-hybrid-headless.util';

describe('windows-hybrid-headless.util', () => {
  describe('parseFactorioExeVersionOutput', () => {
    it('extracts standard 3-part version from --version stdout', () => {
      const sample =
        'Version: 2.0.55 (build 83138 expansion, win64)\nBinary version: 64\nMap input version: 1.0.0-0';
      expect(parseFactorioExeVersionOutput(sample)).toBe('2.0.55');
    });

    it('returns empty string when version line is absent', () => {
      expect(parseFactorioExeVersionOutput('unexpected output')).toBe('');
    });
  });

  describe('parseSteamLibraryFoldersVdf', () => {
    it('parses and unescapes multiple library folder paths', () => {
      const vdf = `
"libraryfolders"
{
  "0"
  {
    "path"    "C:\\\\Program Files (x86)\\\\Steam"
  }
  "1"
  {
    "path"    "D:\\\\SteamLibrary"
  }
}
`;
      expect(parseSteamLibraryFoldersVdf(vdf)).toEqual([
        'C:\\Program Files (x86)\\Steam',
        'D:\\SteamLibrary',
      ]);
    });
  });

  describe('readBaseDataVersion', () => {
    let tempDir: string;

    beforeEach(() => {
      tempDir = mkdtempSync(join(tmpdir(), 'fcc-hybrid-test-'));
    });

    afterEach(() => {
      rmSync(tempDir, { recursive: true, force: true });
    });

    it('reads version from data/base/info.json', () => {
      const baseDir = join(tempDir, 'data', 'base');
      mkdirSync(baseDir, { recursive: true });
      writeFileSync(
        join(baseDir, 'info.json'),
        JSON.stringify({ name: 'base', version: '2.0.55' }),
        'utf-8',
      );
      expect(readBaseDataVersion(tempDir)).toBe('2.0.55');
    });

    it('returns empty string when info.json is missing', () => {
      expect(readBaseDataVersion(tempDir)).toBe('');
    });
  });
});
