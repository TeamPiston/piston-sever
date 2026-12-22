import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { execFile } from 'child_process';
import * as fs from 'fs/promises';
import * as path from 'path';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

/**
 * QIDI Studio에 들어 있는 공식 설정 이름. 프린터·판·필라멘트가 바뀌면 env로 바꾼다.
 * 필라멘트 파일은 `<필라멘트> @<프린터>.json` 이름 규칙을 따른다.
 */
const DEFAULTS = {
  QIDI_MACHINE: 'Qidi X-Max 4 0.4 nozzle',
  QIDI_PROCESS: '0.20mm Standard @X-Max 4',
  QIDI_FILAMENT: 'Generic PLA',
  // 학교 X-Max 4 기본 판. CLI는 판을 지정하지 않으면 Cool Plate(PLA 35°C)로 자른다.
  QIDI_BED_TYPE: 'Textured PEI Plate',
};

/** CLI는 모르는 판 이름을 조용히 Cool Plate(PLA 35°C)로 바꾸므로 미리 막는다. */
const BED_TYPES = [
  'Textured PEI Plate',
  'High Temp Plate',
  'Engineering Plate',
  'Cool Plate',
  'Supertack Plate',
];

/**
 * QIDI Studio CLI로 슬라이싱한다. QIDI 공식 시작 G-code가 들어가 QIDI Box 칸 선택·퍼지까지 처리된다.
 */
@Injectable()
export class QidiStudioAdapter {
  private readonly logger = new Logger(QidiStudioAdapter.name);

  constructor(private readonly configService: ConfigService) {}

  async slice(
    stlPath: string,
    gcodePath: string,
    {
      process = {},
      filament = {},
    }: {
      process?: Record<string, string>;
      filament?: Record<string, string>;
    } = {},
  ): Promise<void> {
    const bin = this.configService.get<string>(
      'QIDI_STUDIO_BIN',
      '/opt/qidi-studio/AppRun',
    );
    const profileDir = this.configService.get<string>(
      'QIDI_PROFILE_DIR',
      '/opt/qidi-studio/resources/profiles/X 4 Series',
    );
    const setting = (key: keyof typeof DEFAULTS) =>
      this.configService.get<string>(key) || DEFAULTS[key];
    const machine = setting('QIDI_MACHINE');
    const bedType = setting('QIDI_BED_TYPE');
    if (!BED_TYPES.includes(bedType)) {
      throw new Error(
        `알 수 없는 QIDI_BED_TYPE: ${bedType} (가능: ${BED_TYPES.join(', ')})`,
      );
    }
    // CLI는 출력 폴더에 plate_1.gcode로 쓰므로 작업마다 임시 폴더를 쓴다.
    const outDir = await fs.mkdtemp(`${gcodePath}.`);
    try {
      // 판 종류는 공정 설정에만 넣을 수 있어 공식 공정을 이어받는 설정을 만든다.
      // 호환 프린터 목록이 없으면 CLI가 거부하므로 공식 공정 파일에서 가져온다.
      const processName = setting('QIDI_PROCESS');
      const { compatible_printers } = JSON.parse(
        await fs.readFile(
          path.join(profileDir, 'process', `${processName}.json`),
          'utf8',
        ),
      ) as { compatible_printers?: string[] };
      const processPath = path.join(outDir, 'process.json');
      await fs.writeFile(
        processPath,
        JSON.stringify({
          type: 'process',
          name: 'piston process',
          from: 'User',
          inherits: processName,
          compatible_printers,
          curr_bed_type: bedType,
          ...process,
        }),
      );
      // 온도 같은 필라멘트 설정도 공식 필라멘트를 이어받는 설정으로 덮어쓴다(값은 필라멘트별 배열).
      const filamentName = `${setting('QIDI_FILAMENT')} @${machine}`;
      const official = JSON.parse(
        await fs.readFile(
          path.join(profileDir, 'filament', `${filamentName}.json`),
          'utf8',
        ),
      ) as { compatible_printers?: string[] };
      const filamentPath = path.join(outDir, 'filament.json');
      await fs.writeFile(
        filamentPath,
        JSON.stringify({
          type: 'filament',
          name: 'piston filament',
          from: 'User',
          inherits: filamentName,
          compatible_printers: official.compatible_printers,
          ...Object.fromEntries(
            Object.entries(filament).map(([key, value]) => [key, [value]]),
          ),
        }),
      );
      const args = [
        '--slice',
        '0',
        '--arrange',
        '1',
        '--orient',
        '0',
        '--load-settings',
        `${path.join(profileDir, 'machine', `${machine}.json`)};${processPath}`,
        '--load-filaments',
        filamentPath,
        '--outputdir',
        outDir,
        stlPath,
      ];
      await this.run(bin, args, outDir, gcodePath);
    } finally {
      await fs.rm(outDir, { recursive: true, force: true });
    }
  }

  /**
   * 설정(프로젝트 설정)과 칠한 색이 들어 있는 3MF를 그대로 자른다. 멀티컬러 출력용.
   */
  async slice3mf(threeMfPath: string, gcodePath: string): Promise<void> {
    const bin = this.configService.get<string>(
      'QIDI_STUDIO_BIN',
      '/opt/qidi-studio/AppRun',
    );
    const outDir = await fs.mkdtemp(`${gcodePath}.`);
    try {
      const args = [
        '--slice',
        '0',
        '--arrange',
        '1',
        '--orient',
        '0',
        '--outputdir',
        outDir,
        threeMfPath,
      ];
      await this.run(bin, args, outDir, gcodePath);
    } finally {
      await fs.rm(outDir, { recursive: true, force: true });
    }
  }

  private async run(
    bin: string,
    args: string[],
    outDir: string,
    gcodePath: string,
  ): Promise<void> {
    this.logger.log(`QIDI Studio 실행: ${args[args.length - 1]}`);
    try {
      // GPT가 만든 SCAD가 렌더링에 몇 시간씩 걸리면 출력 큐 전체가 멈추므로 시간을 제한한다.
      await execFileAsync(bin, args, {
        timeout: 5 * 60_000,
        killSignal: 'SIGKILL',
        maxBuffer: 20 * 1024 * 1024,
      });
      await fs.rename(path.join(outDir, 'plate_1.gcode'), gcodePath);
    } catch (error) {
      throw new Error(
        `QIDI Studio 슬라이싱 실패: ${await this.failureReason(outDir, error)}`,
      );
    }
  }

  /** CLI는 실패 이유를 result.json에 남긴다. */
  private async failureReason(outDir: string, error: unknown) {
    try {
      const result = JSON.parse(
        await fs.readFile(path.join(outDir, 'result.json'), 'utf8'),
      ) as { error_string?: string; return_code?: number };
      if (result.error_string) {
        return `${result.error_string} (code ${result.return_code})`;
      }
    } catch {
      // result.json이 없으면 프로세스 오류를 그대로 쓴다.
    }
    return (error as Error).message;
  }
}
