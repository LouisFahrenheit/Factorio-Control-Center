import { diskUpload, UPLOAD_LIMITS } from './upload.config';

describe('diskUpload', () => {
  it('applies the size limit and a single-file cap', () => {
    const opts = diskUpload(UPLOAD_LIMITS.tls);
    expect(opts.limits).toEqual({ fileSize: 64 * 1024, files: 1 });
  });

  it('keeps a sanitized extension and never reuses the client file name', () => {
    const storage = diskUpload(1).storage as unknown as {
      getFilename: (
        req: unknown,
        file: { originalname: string },
        cb: (err: Error | null, name?: string) => void,
      ) => void;
    };
    const names: string[] = [];
    for (const originalname of [
      'my-mod.ZIP',
      '../../evil.zip',
      'noext',
      'weird.ex$e',
    ]) {
      storage.getFilename({}, { originalname }, (_e, name) =>
        names.push(name ?? ''),
      );
    }
    expect(names[0]).toMatch(/^fcc-upload-[0-9a-f]{16}\.zip$/);
    expect(names[1]).toMatch(/^fcc-upload-[0-9a-f]{16}\.zip$/);
    expect(names[2]).toMatch(/^fcc-upload-[0-9a-f]{16}$/);
    expect(names[3]).toMatch(/^fcc-upload-[0-9a-f]{16}$/);
  });
});
