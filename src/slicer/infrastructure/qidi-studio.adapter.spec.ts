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

/** CLI 대신 실행 인자를 기록하고 출력 폴더(--outputdir)에 결과 파일을 쓰는 가짜 실행. */
function fakeCli(
  write: (outDir: string) => Promise<void>,
  exitError?: Error,
): {
  args: string[];
  process: Record<string, unknown>;
  filament: Record<string, unknown>;
} {
  const seen = { args: [] as string[], process: {}, filament: {} };
  (execFile as unknown as jest.Mock).mockImplementation(
    (_bin: string, args: string[], _opts: unknown, cb: ExecCallback) => {
      seen.args = args;
      const outDir = args[args.indexOf('--outputdir') + 1];
      const processPath =
        args[args.indexOf('--load-settings') + 1].split(';')[1];
      const read = async (file: string) =>
        JSON.parse(await fs.readFile(file, 'utf8')) as Record<string, unknown>;
      void Promise.all([
        read(processPath),
        read(args[args.indexOf('--load-filaments') + 1]),
      ])
        .then(([process, filament]) => {
          seen.process = process;
          seen.filament = filament;
          return write(outDir);
        })
        .then(() => cb(exitError ?? null, '', ''));
    },
  );
  return seen;
}

describe('QidiStudioAdapter', () => {
  let dir: string;
  let profileDir: string;
  let env: Record<string, string>;
  let adapter: QidiStudioAdapter;

  beforeEach(async () => {
    jest.clearAllMocks();
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qidi-'));
    profileDir = path.join(dir, 'X 4 Series');
    await fs.mkdir(path.join(profileDir, 'process'), { recursive: true });
    await fs.writeFile(
      path.join(profileDir, 'process', '0.20mm Standard @X-Max 4.json'),
      JSON.stringify({ compatible_printers: ['X-Max 4 0.4 nozzle'] }),
    );
    await fs.mkdir(path.join(profileDir, 'filament'));
    for (const name of ['Generic PLA', 'QIDI PETG Tough']) {
      await fs.writeFile(
        path.join(
          profileDir,
          'filament',
          `${name} @Qidi X-Max 4 0.4 nozzle.json`,
        ),
        JSON.stringify({ compatible_printers: ['X-Max 4 0.4 nozzle'] }),
      );
    }
    env = { QIDI_PROFILE_DIR: profileDir };
    adapter = new QidiStudioAdapter({
      get: (key: string, fallback?: string) => env[key] ?? fallback,
    } as unknown as ConfigService);
  });

  afterEach(() => fs.rm(dir, { recursive: true, force: true }));

  const workFiles = async () =>
    (await fs.readdir(dir)).filter((name) => name !== 'X 4 Series');

  it('X-Max 4 공식 설정과 Textured PEI 판으로 자르고 결과만 남긴다', async () => {
    const seen = fakeCli((outDir) =>
      fs.writeFile(path.join(outDir, 'plate_1.gcode'), 'G28'),
    );
    const gcodePath = path.join(dir, '1.gcode');

    await adapter.slice('/in/model.stl', gcodePath);

    expect(await fs.readFile(gcodePath, 'utf8')).toBe('G28');
    expect(await workFiles()).toEqual(['1.gcode']);
    expect(seen.args).toContain('/in/model.stl');
    expect(seen.filament).toMatchObject({
      inherits: 'Generic PLA @Qidi X-Max 4 0.4 nozzle',
      compatible_printers: ['X-Max 4 0.4 nozzle'],
    });
    expect(seen.args[seen.args.indexOf('--load-settings') + 1]).toContain(
      path.join(profileDir, 'machine', 'Qidi X-Max 4 0.4 nozzle.json'),
    );
    expect(seen.process).toMatchObject({
      inherits: '0.20mm Standard @X-Max 4',
      compatible_printers: ['X-Max 4 0.4 nozzle'],
      curr_bed_type: 'Textured PEI Plate',
    });
  });

  it('판 종류와 필라멘트는 env로 바꿀 수 있다', async () => {
    env.QIDI_BED_TYPE = 'High Temp Plate';
    env.QIDI_FILAMENT = 'QIDI PETG Tough';
    const seen = fakeCli((outDir) =>
      fs.writeFile(path.join(outDir, 'plate_1.gcode'), 'G28'),
    );

    await adapter.slice('/in/model.stl', path.join(dir, '3.gcode'));

    expect(seen.process).toMatchObject({ curr_bed_type: 'High Temp Plate' });
    expect(seen.filament).toMatchObject({
      inherits: 'QIDI PETG Tough @Qidi X-Max 4 0.4 nozzle',
    });
  });

  it('공정 설정과 필라멘트 설정(필라멘트별 배열)을 덮어쓴다', async () => {
    const seen = fakeCli((outDir) =>
      fs.writeFile(path.join(outDir, 'plate_1.gcode'), 'G28'),
    );

    await adapter.slice('/in/model.stl', path.join(dir, '5.gcode'), {
      process: { enable_support: '1', layer_height: '0.12' },
      filament: { nozzle_temperature: '205' },
    });

    expect(seen.process).toMatchObject({
      enable_support: '1',
      layer_height: '0.12',
      curr_bed_type: 'Textured PEI Plate',
    });
    expect(seen.filament).toMatchObject({ nozzle_temperature: ['205'] });
  });

  it('모르는 판 이름은 자르기 전에 거부한다(CLI가 Cool Plate로 바꾸는 것 방지)', async () => {
    env.QIDI_BED_TYPE = 'Smooth PEI Plate';

    await expect(
      adapter.slice('/in/model.stl', path.join(dir, '4.gcode')),
    ).rejects.toThrow('알 수 없는 QIDI_BED_TYPE');
    expect(execFile).not.toHaveBeenCalled();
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
    expect(await workFiles()).toEqual([]);
  });
});
