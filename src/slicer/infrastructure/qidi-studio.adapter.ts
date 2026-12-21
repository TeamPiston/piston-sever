import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { execFile } from 'child_process';
import * as fs from 'fs/promises';
import * as path from 'path';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

/** QIDI Studio에 들어 있는 X-Max 4 공식 설정(0.4 노즐, 0.20mm 표준, 일반 PLA). */
const MACHINE = 'machine/Qidi X-Max 4 0.4 nozzle.json';
const PROCESS = 'process/0.20mm Standard @X-Max 4.json';
const FILAMENT = 'filament/Generic PLA @Qidi X-Max 4 0.4 nozzle.json';

/**
 * QIDI Studio CLI로 슬라이싱한다. QIDI 공식 시작 G-code가 들어가 QIDI Box 칸 선택·퍼지까지 처리된다.
 */
@Injectable()
export class QidiStudioAdapter {
  private readonly logger = new Logger(QidiStudioAdapter.name);

  constructor(private readonly configService: ConfigService) {}

  async slice(stlPath: string, gcodePath: string): Promise<void> {
    const bin = this.configService.get<string>(
      'QIDI_STUDIO_BIN',
      '/opt/qidi-studio/AppRun',
    );
    const profileDir = this.configService.get<string>(
      'QIDI_PROFILE_DIR',
      '/opt/qidi-studio/resources/profiles/X 4 Series',
    );
    // CLI는 출력 폴더에 plate_1.gcode로 쓰므로 작업마다 임시 폴더를 쓴다.
    const outDir = await fs.mkdtemp(`${gcodePath}.`);
    try {
      const args = [
        '--slice',
        '0',
        '--arrange',
        '1',
        '--orient',
        '0',
        '--load-settings',
        `${path.join(profileDir, MACHINE)};${path.join(profileDir, PROCESS)}`,
        '--load-filaments',
        path.join(profileDir, FILAMENT),
        '--outputdir',
        outDir,
        stlPath,
      ];
      this.logger.log(`QIDI Studio 실행: ${stlPath}`);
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
    } finally {
      await fs.rm(outDir, { recursive: true, force: true });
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
