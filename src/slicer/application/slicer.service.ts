import { Injectable, Logger } from '@nestjs/common';
import * as fs from 'fs/promises';
import * as path from 'path';
import { ConfigService } from '@nestjs/config';
import { FilesService } from '../../files/application/files.service';
import { QidiStudioAdapter } from '../infrastructure/qidi-studio.adapter';
import {
  buildPainted3mf,
  hexToRgb,
  orientForPrint,
  paintTriangles,
  parseGlb,
  projectSettingsFor,
} from './color-print';

/**
 * STL 파일을 QIDI Studio CLI로 G-code로 슬라이싱하는 서비스.
 */
@Injectable()
export class SlicerService {
  private readonly logger = new Logger(SlicerService.name);

  constructor(
    private readonly qidiStudio: QidiStudioAdapter,
    private readonly filesService: FilesService,
    private readonly configService: ConfigService,
  ) {}

  /**
   * 주어진 STL 파일을 슬라이싱하여 jobId 기준 파일명의 G-code를 출력 디렉터리에 생성하고,
   * 생성된 G-code 파일 경로를 반환한다.
   */
  async slice(stlPath: string, jobId: string): Promise<string> {
    const outputDir = await this.filesService.resolveOutputDir();
    const gcodePath = path.join(outputDir, `${jobId}.gcode`);
    this.logger.log(`슬라이싱 시작: ${stlPath} → ${gcodePath}`);
    await this.qidiStudio.slice(stlPath, gcodePath);
    this.logger.log(`슬라이싱 완료: ${gcodePath}`);
    return gcodePath;
  }

  /**
   * 색 있는 GLB를 Box 칸 색으로 칠해 여러 색 G-code를 만든다.
   * 삼각형마다 가장 가까운 칸 색을 칠한 3MF를 QIDI Studio GUI 프로젝트 설정(템플릿)과 함께 자른다.
   */
  async sliceColor(
    glb: Buffer,
    slots: { slot: number; color: string }[],
    jobId: string,
    sizeMm: number,
  ): Promise<string> {
    const outputDir = await this.filesService.resolveOutputDir();
    const threeMfPath = path.join(outputDir, `${jobId}.3mf`);
    const gcodePath = path.join(outputDir, `${jobId}.gcode`);
    const templatePath = this.configService.get<string>(
      'QIDI_PROJECT_TEMPLATE',
      path.resolve('src/slicer/profiles/qidi-x-max4-project.json'),
    );

    const { mesh, labels } = this.paint(glb, slots);
    const template = JSON.parse(
      await fs.readFile(templatePath, 'utf8'),
    ) as Record<string, unknown>;
    // 템플릿 필라멘트 n번 = Box n번 칸. 쓰지 않는 칸 색은 템플릿 값을 그대로 둔다.
    const boxColors: string[] = [];
    for (const { slot, color } of slots) boxColors[slot] = color;
    await fs.writeFile(
      threeMfPath,
      buildPainted3mf(
        orientForPrint(mesh.positions, sizeMm),
        mesh.indices,
        labels,
        slots.map(({ slot }) => slot + 1),
        projectSettingsFor(template, boxColors),
      ),
    );
    this.logger.log(`컬러 슬라이싱 시작: ${threeMfPath} → ${gcodePath}`);
    try {
      await this.qidiStudio.slice3mf(threeMfPath, gcodePath);
    } finally {
      await fs.rm(threeMfPath, { force: true });
    }
    this.logger.log(`컬러 슬라이싱 완료: ${gcodePath}`);
    return gcodePath;
  }

  /**
   * 컬러 출력과 똑같이 칠한 결과(삼각형별 palette 인덱스). 출력 확인창의 컬러 미리보기에 쓴다.
   * GLB 삼각형 순서와 같다.
   */
  paintForPreview(
    glb: Buffer,
    slots: { slot: number; color: string }[],
  ): Uint8Array {
    return this.paint(glb, slots).labels;
  }

  private paint(glb: Buffer, slots: { slot: number; color: string }[]) {
    const mesh = parseGlb(glb);
    const palette = slots.map(({ slot, color }) => ({
      slot,
      rgb: hexToRgb(color),
    }));
    return { mesh, labels: paintTriangles(mesh, palette) };
  }
}
