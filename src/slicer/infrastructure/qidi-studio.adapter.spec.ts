import type { ConfigService } from '@nestjs/config';
import { execFile } from 'child_process';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { QidiStudioAdapter } from './qidi-studio.adapter';

jest.mock('child_process', () => ({ execFile: jest.fn() }));

type ExecCallback = (
  error: Error | null,
  stdout: string,
  stderr: string,
) => void;

/** CLI 대신 출력 폴더(--outputdir)에 결과 파일을 쓰는 가짜 실행. */
function fakeCli(write: (outDir: string) => Promise<void>, exitError?: Error) {
  (execFile as unknown as jest.Mock).mockImplementation(
    (_bin: string, args: string[], _opts: unknown, cb: ExecCallback) => {
      const outDir = args[args.indexOf('--outputdir') + 1];
      void write(outDir).then(() => cb(exitError ?? null, '', ''));
    },
  );
}

describe('QidiStudioAdapter', () => {
  let dir: string;
  let adapter: QidiStudioAdapter;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qidi-'));
    adapter = new QidiStudioAdapter({
      get: (key: string, fallback: string) =>
        key === 'QIDI_PROFILE_DIR' ? '/profiles/X 4 Series' : fallback,
    } as unknown as ConfigService);
  });

  afterEach(() => fs.rm(dir, { recursive: true, force: true }));

  it('X-Max 4 공식 설정으로 자르고 plate_1.gcode를 요청한 경로로 옮긴 뒤 임시 폴더를 지운다', async () => {
    fakeCli((outDir) =>
      fs.writeFile(path.join(outDir, 'plate_1.gcode'), 'G28'),
    );
    const gcodePath = path.join(dir, '1.gcode');

    await adapter.slice('/in/model.stl', gcodePath);

    expect(await fs.readFile(gcodePath, 'utf8')).toBe('G28');
    expect(await fs.readdir(dir)).toEqual(['1.gcode']);
    const [[, args]] = (execFile as unknown as jest.Mock).mock.calls as [
      [string, string[]],
    ];
    expect(args).toEqual(
      expect.arrayContaining([
        '--slice',
        '--load-settings',
        '/profiles/X 4 Series/machine/Qidi X-Max 4 0.4 nozzle.json;/profiles/X 4 Series/process/0.20mm Standard @X-Max 4.json',
        '--load-filaments',
        '/profiles/X 4 Series/filament/Generic PLA @Qidi X-Max 4 0.4 nozzle.json',
        '/in/model.stl',
      ]),
    );
  });

  it('실패하면 result.json의 이유를 담아 던지고 임시 폴더를 지운다', async () => {
    fakeCli(
      (outDir) =>
        fs.writeFile(
          path.join(outDir, 'result.json'),
          JSON.stringify({
            error_string: 'Nothing to be sliced',
            return_code: -51,
          }),
        ),
      new Error('exit 205'),
    );

    await expect(
      adapter.slice('/in/model.stl', path.join(dir, '2.gcode')),
    ).rejects.toThrow('Nothing to be sliced (code -51)');
    expect(await fs.readdir(dir)).toEqual([]);
  });
});
