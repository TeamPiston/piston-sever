import { Injectable, Logger } from '@nestjs/common';
import * as fs from 'fs/promises';
import * as path from 'path';
import { ConfigService } from '@nestjs/config';
import { FilesService } from '../../files/application/files.service';
import { QidiStudioAdapter } from '../infrastructure/qidi-studio.adapter';
import {
  buildPainted3mf,
  estimatedSeconds,
  filamentGrams,
  hexToRgb,
  orientForPrint,
  paintTriangles,
  parseGlb,
  projectSettingsFor,
  useBoxSlot,
} from './color-print';
import { PrintSettings, qidiSettings } from './print-settings';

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
  async slice(
    stlPath: string,
    jobId: string,
    {
      support,
      tool = 0,
      settings,
    }: { support?: boolean; tool?: number; settings?: PrintSettings } = {},
  ): Promise<string> {
    const outputDir = await this.filesService.resolveOutputDir();
    const gcodePath = path.join(outputDir, `${jobId}.gcode`);
    this.logger.log(`슬라이싱 시작: ${stlPath} → ${gcodePath}`);
    await this.qidiStudio.slice(
      stlPath,
      gcodePath,
      qidiSettings(support, settings),
    );
    // 시작 칸과 첫 도구를 고른 칸을 출력하는 도구 번호로 바꾼다(프린터가 그 도구를 연결된 칸으로 보낸다).
    if (tool !== 0) {
      await fs.writeFile(
        gcodePath,
        useBoxSlot(await fs.readFile(gcodePath, 'utf8'), tool),
      );
    }
    this.logger.log(`슬라이싱 완료: ${gcodePath}`);
    return gcodePath;
  }

  /**
   * 색 있는 GLB를 Box 칸 색으로 칠해 여러 색 G-code를 만든다.
   * 삼각형마다 가장 가까운 칸 색을 칠한 3MF를 QIDI Studio GUI 프로젝트 설정(템플릿)과 함께 자른다.
   */
  async sliceColor(
    glb: Buffer,
    slots: { slot: number; color: string; tool: number }[],
    jobId: string,
    sizeMm: number,
    support = false,
    settings?: PrintSettings,
  ): Promise<string> {
    const outputDir = await this.filesService.resolveOutputDir();
    const threeMfPath = path.join(outputDir, `${jobId}.3mf`);
    const gcodePath = path.join(outputDir, `${jobId}.gcode`);
    const templatePath = this.configService.get<string>(
      'QIDI_PROJECT_TEMPLATE',
      path.resolve('src/slicer/profiles/qidi-x-max4-project.json'),
    );

    const { mesh, labels } = this.paint(glb, slots, settings?.vividColors);
    const template = JSON.parse(
      await fs.readFile(templatePath, 'utf8'),
    ) as Record<string, unknown>;
    // 템플릿 필라멘트 n번 = G-code 도구 T(n-1). 칸이 아니라 그 칸으로 출력하는 도구 번호에 색을 둔다.
    // 쓰지 않는 필라멘트 색은 템플릿 값을 그대로 둔다.
    const boxColors: string[] = [];
    for (const { tool, color } of slots) boxColors[tool] = color;
    await fs.writeFile(
      threeMfPath,
      buildPainted3mf(
        orientForPrint(mesh.positions, sizeMm),
        mesh.indices,
        labels,
        slots.map(({ tool }) => tool + 1),
        projectSettingsFor(
          template,
          boxColors,
          qidiSettings(support, settings),
        ),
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
    vividColors = false,
  ): Uint8Array {
    return this.paint(glb, slots, vividColors).labels;
  }

  private paint(
    glb: Buffer,
    slots: { slot: number; color: string }[],
    vividColors = false,
  ) {
    const mesh = parseGlb(glb);
    const palette = slots.map(({ slot, color }) => ({
      slot,
      rgb: hexToRgb(color),
    }));
    return {
      mesh,
      labels: paintTriangles(mesh, palette, undefined, vividColors),
    };
  }

  /** G-code 머리말에서 슬라이서 예상 출력 시간(초)을 읽는다. */
  async estimatedSeconds(gcodePath: string): Promise<number | null> {
    return (await this.summary(gcodePath)).estimatedSeconds;
  }

  /** G-code의 슬라이서 예상 시간(초)과 필라멘트 사용량(g). 못 읽으면 null. */
  async summary(gcodePath: string): Promise<{
    estimatedSeconds: number | null;
    filamentGrams: number | null;
  }> {
    const file = await fs.open(gcodePath, 'r');
    try {
      // QIDI Studio는 예상 시간을 파일 끝에 적으므로 앞뒤 64KB를 모두 본다.
      const { size } = await file.stat();
      const chunk = 64 * 1024;
      const read = async (position: number) => {
        const buffer = Buffer.alloc(chunk);
        const { bytesRead } = await file.read(buffer, 0, chunk, position);
        return buffer.subarray(0, bytesRead).toString('utf8');
      };
      const text = (await read(Math.max(0, size - chunk))) + (await read(0));
      return {
        estimatedSeconds: estimatedSeconds(text),
        filamentGrams: filamentGrams(text),
      };
    } finally {
      await file.close();
    }
  }
}
