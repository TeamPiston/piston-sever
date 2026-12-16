import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { exec } from 'child_process';
import * as fs from 'fs/promises';
import * as path from 'path';
import { promisify } from 'util';
import { FilesService } from '../../files/application/files.service';
import { SCAD_GENERATOR_PORT } from '../domain/ports/scad-generator.port';
import type { ScadGeneratorPort } from '../domain/ports/scad-generator.port';

const execAsync = promisify(exec);

/**
 * 프롬프트로부터 OpenSCAD(.scad) 파일을 생성하고 이를 STL로 변환하는 서비스.
 */
@Injectable()
export class OpenscadService {
  private readonly logger = new Logger(OpenscadService.name);

  constructor(
    @Inject(SCAD_GENERATOR_PORT) private readonly generator: ScadGeneratorPort,
    private readonly configService: ConfigService,
    private readonly filesService: FilesService,
  ) {}

  /**
   * ScadGeneratorPort로 프롬프트를 변환해 얻은 SCAD 코드를
   * `{jobId}.scad` 파일로 출력 디렉터리에 저장하고 파일 경로를 반환한다.
   */
  async generateScad(prompt: string, jobId: string): Promise<string> {
    const scadContent = await this.generator.generate(prompt);
    const outputDir = await this.filesService.resolveOutputDir();
    const scadPath = path.join(outputDir, `${jobId}.scad`);
    await fs.writeFile(scadPath, scadContent, 'utf-8');
    this.logger.log(`SCAD 파일 생성: ${scadPath}`);
    return scadPath;
  }

  /**
   * OPENSCAD_BIN(기본 '/usr/bin/openscad') 실행 파일로 주어진 .scad 파일을
   * `{jobId}.stl`로 변환하고 생성된 STL 파일 경로를 반환한다.
   */
  async convertToStl(scadPath: string, jobId: string): Promise<string> {
    const outputDir = await this.filesService.resolveOutputDir();
    const stlPath = path.join(outputDir, `${jobId}.stl`);
    const openscadBin = this.configService.get<string>(
      'OPENSCAD_BIN',
      '/usr/bin/openscad',
    );
    const cmd = `"${openscadBin}" -o "${stlPath}" "${scadPath}"`;
    this.logger.log(`OpenSCAD 실행: ${cmd}`);
    // GPT가 만든 SCAD가 렌더링에 몇 시간씩 걸리면 출력 큐 전체가 멈추므로 시간을 제한한다.
    await execAsync(cmd, {
      timeout: 3 * 60_000,
      killSignal: 'SIGKILL',
      maxBuffer: 10 * 1024 * 1024,
    });
    this.logger.log(`STL 변환 완료: ${stlPath}`);
    return stlPath;
  }
}
