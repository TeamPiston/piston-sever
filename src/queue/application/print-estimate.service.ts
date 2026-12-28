import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { FilesService } from '../../files/application/files.service';
import { PrinterService } from '../../printer/application/printer.service';
import { SlicerService } from '../../slicer/application/slicer.service';
import { normalizeStl } from '../../slicer/application/stl-normalize';
import { PrintRequestOptions } from '../entities/print-task.entity';
import { MODEL_SIZE_MM } from '../infrastructure/print-job.processor';
import { QueueService } from './queue.service';

export type PrintEstimate =
  | { id: string; status: 'pending' }
  | {
      id: string;
      status: 'done';
      /** 슬라이서 예상 시간(초) */
      estimatedSeconds: number | null;
      /** 필라멘트 사용량(g, 컬러면 퍼지 포함 합계) */
      filamentGrams: number | null;
    }
  | { id: string; status: 'failed'; message: string };

/** 결과를 보관하는 시간. 같은 설정은 이 동안 다시 자르지 않는다. */
const KEEP_MS = 60 * 60_000;
/** 기다리는 계산이 이만큼 쌓이면 새 요청을 받지 않는다(슬라이싱은 CPU를 많이 쓴다). */
const MAX_PENDING = 3;

/**
 * 출력하기 전에 실제 출력과 같은 설정으로 슬라이싱만 해서 예상 시간과 필라멘트 양을 알려 준다.
 * 슬라이싱은 수 분 걸릴 수 있어 바로 id를 돌려주고, 하나씩 차례로 계산한다.
 */
@Injectable()
export class PrintEstimateService {
  private readonly logger = new Logger(PrintEstimateService.name);
  private readonly estimates = new Map<
    string,
    { userId: string; key: string; createdAt: number; result: PrintEstimate }
  >();
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private readonly queueService: QueueService,
    private readonly filesService: FilesService,
    private readonly printerService: PrinterService,
    private readonly slicerService: SlicerService,
  ) {}

  async start(
    userId: string,
    options: PrintRequestOptions,
  ): Promise<PrintEstimate> {
    const base = await this.queueService.modelBase(userId, options);
    if (!base) {
      throw new BadRequestException(
        '예상 시간은 Meshy 모델(meshyTaskId 또는 artworkId)로만 계산할 수 있습니다.',
      );
    }
    const multi = options.colorMode === 'multi';
    if (!(await this.filesService.exists(`${base}.${multi ? 'glb' : 'stl'}`))) {
      throw new NotFoundException(
        multi
          ? '이 모델에는 색 정보가 없어 컬러로 계산할 수 없습니다.'
          : '모델을 찾을 수 없습니다.',
      );
    }
    const slots = multi
      ? await this.printerService.getColorSlots(userId, options.printerId)
      : [];
    if (multi && slots.length < 2) {
      throw new BadRequestException(
        '컬러로 출력하려면 프린터 Box에 PLA 필라멘트가 2개 이상 꽂혀 있어야 합니다.',
      );
    }

    this.forgetOld();
    // 단색 칸은 시간에 영향이 없어 같은 계산으로 본다.
    const key = JSON.stringify([
      base,
      multi,
      options.sizeMm ?? MODEL_SIZE_MM,
      options.support ?? false,
      options.settings ?? {},
      slots.map(({ slot, color }) => [slot, color]),
    ]);
    const cached = [...this.estimates.values()].find(
      (entry) =>
        entry.userId === userId &&
        entry.key === key &&
        entry.result.status !== 'failed',
    );
    if (cached) return cached.result;

    const pending = [...this.estimates.values()].filter(
      ({ result }) => result.status === 'pending',
    ).length;
    if (pending >= MAX_PENDING) {
      throw new ServiceUnavailableException(
        '예상 시간 계산이 밀려 있습니다. 잠시 후 다시 시도해 주세요.',
      );
    }

    const id = randomUUID();
    const entry = {
      userId,
      key,
      createdAt: Date.now(),
      result: { id, status: 'pending' } as PrintEstimate,
    };
    this.estimates.set(id, entry);
    this.chain = this.chain.then(async () => {
      entry.result = await this.run(id, base, options, slots);
    });
    return entry.result;
  }

  get(userId: string, id: string): PrintEstimate {
    const entry = this.estimates.get(id);
    if (!entry || entry.userId !== userId) {
      throw new NotFoundException('예상 시간 계산을 찾을 수 없습니다.');
    }
    return entry.result;
  }

  private async run(
    id: string,
    base: string,
    options: PrintRequestOptions,
    slots: { slot: number; color: string; tool: number }[],
  ): Promise<PrintEstimate> {
    const sizeMm = options.sizeMm ?? MODEL_SIZE_MM;
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'estimate-'));
    let gcodePath: string | undefined;
    try {
      if (options.colorMode === 'multi') {
        gcodePath = await this.slicerService.sliceColor(
          await this.filesService.downloadBuffer(`${base}.glb`),
          slots,
          `estimate-${id}`,
          sizeMm,
          options.support,
          options.settings,
        );
      } else {
        const stlPath = path.join(dir, 'model.stl');
        await fs.writeFile(
          stlPath,
          normalizeStl(
            await this.filesService.downloadBuffer(`${base}.stl`),
            sizeMm,
          ),
        );
        gcodePath = await this.slicerService.slice(stlPath, `estimate-${id}`, {
          support: options.support,
          settings: options.settings,
        });
      }
      return {
        id,
        status: 'done',
        ...(await this.slicerService.summary(gcodePath)),
      };
    } catch (error) {
      this.logger.warn(`예상 시간 계산 실패: ${(error as Error).message}`);
      return {
        id,
        status: 'failed',
        message:
          '이 설정으로는 슬라이싱하지 못했습니다. 크기나 설정을 바꿔 보세요.',
      };
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
      if (gcodePath) await fs.rm(gcodePath, { force: true });
    }
  }

  private forgetOld() {
    const now = Date.now();
    for (const [id, entry] of this.estimates) {
      if (
        entry.result.status !== 'pending' &&
        now - entry.createdAt > KEEP_MS
      ) {
        this.estimates.delete(id);
      }
    }
  }
}
