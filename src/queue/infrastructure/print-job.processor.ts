import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DelayedError, Job, UnrecoverableError } from 'bullmq';
import { randomUUID } from 'crypto';
import * as fs from 'fs/promises';
import * as path from 'path';
import { Repository } from 'typeorm';
import { FilesService } from '../../files/application/files.service';
import { describeOpenAiError } from '../../openai/openai-error';
import { OpenscadService } from '../../openscad/application/openscad.service';
import { PrinterService } from '../../printer/application/printer.service';
import { SlicerService } from '../../slicer/application/slicer.service';
import type { PrintSettings } from '../../slicer/application/print-settings';
import { normalizeStl } from '../../slicer/application/stl-normalize';
import { PrintTask } from '../entities/print-task.entity';

/**
 * 출력 파이프라인 작업을 처리하는 BullMQ 큐의 이름.
 */
export const PRINT_PIPELINE_QUEUE = 'print-pipeline';

/** Meshy 모델 기본 크기(가장 긴 변, mm). 요청에 sizeMm가 있으면 그 값을 쓴다. */
export const MODEL_SIZE_MM = 80;

/**
 * 출력 파이프라인 작업(job)의 데이터 구조.
 * 현재 진행 단계와 각 단계 산출물 경로를 담아 재시도 시 완료된 단계를 건너뛸 수 있게 한다.
 */
export interface PrintJobData {
  /** 이 작업이 속한 PrintTask(DB) 행의 id. */
  printTaskId: number;
  userId: string;
  /** SCAD 코드 생성에 사용되는 원본 프롬프트(또는 작품명). */
  prompt: string;
  /** 출력할 등록 프린터. 없으면 env의 기본 프린터(MOONRAKER_URL)로 보낸다. */
  printerId?: string;
  /** 생성 대신 출력할 MinIO의 STL key(Meshy 결과). 있으면 SCAD 생성을 건너뛴다. */
  sourceKey?: string;
  /** 컬러 출력할 MinIO의 GLB key(텍스처 있는 Meshy 결과). 있으면 Box 색에 맞춰 여러 색으로 슬라이싱한다. */
  colorSourceKey?: string;
  /** 단색 출력에 쓸 Box 칸(0부터). 없으면 1번 칸. */
  slot?: number;
  /** Meshy 모델의 가장 긴 변(mm). 없으면 MODEL_SIZE_MM. */
  sizeMm?: number;
  /** 자동 서포트 */
  support?: boolean;
  /** 세부 출력 설정 */
  settings?: PrintSettings;
  /** 파이프라인의 현재 진행 단계. */
  stage: 'generate' | 'slice' | 'print' | 'printing' | 'done';
  /** 생성된 SCAD 파일 경로 (생성 단계 완료 후 설정). */
  scadPath?: string;
  /** SCAD로부터 변환된 STL 파일 경로 (STL 변환 완료 후 설정). */
  stlPath?: string;
  /** 슬라이싱 결과 G-code 파일 경로 (슬라이싱 완료 후 설정). */
  gcodePath?: string;
  /** MinIO에 업로드된 STL 파일의 공개 URL (STL 업로드 완료 후 설정). */
  modelUrl?: string;
}

/** 프린터가 비기를 기다릴 때 다시 확인하는 간격. */
export const PRINTER_WAIT_MS = 60_000;

const STAGE_PROGRESS: Record<PrintJobData['stage'], number> = {
  generate: 10,
  slice: 40,
  print: 60,
  printing: 70,
  done: 100,
};

/**
 * SCAD 생성 → STL 변환 → 슬라이싱 → 출력으로 이어지는 출력 파이프라인 작업을 처리하는 BullMQ 프로세서.
 * 각 단계 완료 시 job 데이터를 갱신해 재시도 시 이미 완료된 단계를 다시 수행하지 않도록 하고,
 * PrintTask(DB) 행의 진행률/상태도 함께 동기화한다.
 */
@Processor(PRINT_PIPELINE_QUEUE)
export class PrintJobProcessor extends WorkerHost {
  private readonly logger = new Logger(PrintJobProcessor.name);

  constructor(
    private readonly openscadService: OpenscadService,
    private readonly slicerService: SlicerService,
    private readonly printerService: PrinterService,
    private readonly filesService: FilesService,
    @InjectRepository(PrintTask)
    private readonly printTasks: Repository<PrintTask>,
  ) {
    super();
  }

  /**
   * job 데이터의 stage를 기준으로 SCAD 생성/STL 변환, 슬라이싱, 출력을 순서대로 수행한다.
   * 각 단계 완료 후 job 데이터를 갱신하여, 재시도 시 이미 완료된 단계와 중복 출력을 건너뛴다.
   */
  async process(job: Job<PrintJobData>, token?: string): Promise<void> {
    const { printTaskId, prompt } = job.data;
    let { stlPath, gcodePath } = job.data;

    if (job.data.stage === 'done') {
      return;
    }

    // generate → STL (이미 완료된 경우 건너뜀)
    if (!stlPath) {
      let scadPath: string | undefined;
      if (job.data.sourceKey) {
        this.logger.log(
          `[${printTaskId}] 저장된 모델 준비: ${job.data.sourceKey}`,
        );
        stlPath = path.join(
          await this.filesService.resolveOutputDir(),
          `${printTaskId}.stl`,
        );
        const source = await this.filesService.downloadBuffer(
          job.data.sourceKey,
        );
        await fs.writeFile(
          stlPath,
          normalizeStl(source, job.data.sizeMm ?? MODEL_SIZE_MM),
        );
      } else {
        this.logger.log(`[${printTaskId}] SCAD 생성 시작`);
        try {
          scadPath = await this.openscadService.generateScad(
            prompt,
            String(printTaskId),
          );
        } catch (error) {
          const described = describeOpenAiError(error);
          if (!described) throw error;
          // 크레딧 부족·키 오류는 다시 시도해도 같으므로 바로 실패시키고 이유를 남긴다.
          throw described.retryable
            ? new Error(described.message)
            : new UnrecoverableError(described.message);
        }
        stlPath = await this.openscadService.convertToStl(
          scadPath,
          String(printTaskId),
        );
      }

      let modelUrl: string | undefined;
      try {
        // 인증 없이 내려받는 경로라 작업 번호처럼 추측할 수 있는 이름을 쓰지 않는다.
        modelUrl = await this.filesService.uploadFile(
          `models/${randomUUID()}.stl`,
          stlPath,
        );
      } catch (error) {
        this.logger.error(`[${printTaskId}] STL MinIO 업로드 실패`, error);
      }

      await job.updateData({
        ...job.data,
        stage: 'slice',
        scadPath,
        stlPath,
        modelUrl,
      });
      await this.printTasks.update(printTaskId, {
        progress: STAGE_PROGRESS.slice,
        modelUrl: modelUrl ?? null,
      });
    }

    // slice → G-code (이미 완료된 경우 건너뜀)
    if (!gcodePath) {
      this.logger.log(`[${printTaskId}] 슬라이싱 시작`);
      gcodePath = job.data.colorSourceKey
        ? await this.sliceInColor(job.data, job.data.colorSourceKey)
        : await this.slicerService.slice(stlPath, String(printTaskId), {
            support: job.data.support,
            tool: await this.toolForSlot(job.data),
            settings: job.data.settings,
          });
      await job.updateData({ ...job.data, stage: 'print', gcodePath });
      await this.updateProgress(printTaskId, 'print');
      // 남은 시간을 슬라이서 예상 시간 기준으로 계산하려고 저장한다.
      const estimated = await this.slicerService
        .estimatedSeconds(gcodePath)
        .catch(() => null);
      if (estimated) {
        await this.printTasks.update(printTaskId, {
          estimatedSeconds: estimated,
        });
      }
    }

    // 생성·슬라이싱 중에 사용자가 취소했으면 프린터로 보내지 않는다.
    if (!(await this.isStillPrinting(printTaskId))) {
      this.logger.log(`[${printTaskId}] 취소된 작업이라 출력하지 않습니다`);
      return;
    }

    // 이전 시도가 출력 명령을 보냈는지 알 수 없다. 중복 출력도, 출력 안 한 채 완료 처리도
    // 하지 않도록 재시도 없이 실패로 끝낸다.
    if (job.data.stage === 'printing') {
      throw new UnrecoverableError(
        '이전 출력 시도가 중간에 실패해 출력 여부를 확인할 수 없습니다. 프린터를 확인한 뒤 다시 요청하세요.',
      );
    }

    // 앞 출력물이 판에 남아 있으면 부딪혀 프린터가 망가질 수 있다. 비고, 치웠다는 확인이 있을 때만 보낸다.
    const { userId, printerId } = job.data;
    const readiness = await this.printerService
      .readiness(userId, printerId)
      .catch(() => 'offline' as const);
    if (readiness !== 'ready') {
      await this.printTasks.update(printTaskId, {
        waitingReason:
          readiness === 'busy'
            ? 'PRINTER_BUSY'
            : readiness === 'bed'
              ? 'BED_NOT_CLEARED'
              : 'PRINTER_OFFLINE',
      });
      // 시도 횟수를 쓰지 않고 다시 기다린다. 기다리는 동안 취소하면 큐에서 빠진다.
      await job.moveToDelayed(Date.now() + PRINTER_WAIT_MS, token);
      throw new DelayedError();
    }
    await this.printTasks.update(printTaskId, { waitingReason: null });

    this.logger.log(`[${printTaskId}] 출력 시작`);
    await job.updateData({ ...job.data, stage: 'printing' });
    await this.updateProgress(printTaskId, 'printing');
    const stillWanted = () => this.isStillPrinting(printTaskId);
    const started = await (printerId
      ? this.printerService.printOnPrinter(
          userId,
          printerId,
          gcodePath,
          stillWanted,
        )
      : this.printerService.print(gcodePath, stillWanted));
    if (!started) {
      this.logger.log(
        `[${printTaskId}] 올리는 중에 취소돼 시작하지 않았습니다`,
      );
    } else if (!(await stillWanted())) {
      // 시작 직전에 취소가 들어왔다. 방금 시작한 것이 이 작업이라 바로 멈춘다.
      await (printerId
        ? this.printerService.cancelOnPrinter(userId, printerId)
        : this.printerService.cancel());
    }

    await job.updateData({ ...job.data, stage: 'done' });
    this.logger.log(`[${printTaskId}] 파이프라인 완료`);
  }

  /** 단색 출력에 고른 칸을 출력하는 G-code 도구 번호. 칸을 고르지 않았으면 undefined(T0 그대로). */
  private async toolForSlot(data: PrintJobData): Promise<number | undefined> {
    if (data.slot === undefined) return undefined;
    const slot = (
      await this.printerService.getColorSlots(data.userId, data.printerId)
    ).find((candidate) => candidate.slot === data.slot);
    if (!slot) {
      throw new UnrecoverableError(
        `Box ${data.slot + 1}번 칸으로 출력할 수 없습니다. PLA 필라멘트가 꽂혀 있는지 확인해 주세요.`,
      );
    }
    return slot.tool;
  }

  /** 프린터 Box에 꽂힌 PLA 색만 써서 컬러로 자른다. */
  private async sliceInColor(
    data: PrintJobData,
    colorSourceKey: string,
  ): Promise<string> {
    const slots = await this.printerService.getColorSlots(
      data.userId,
      data.printerId,
    );
    if (slots.length < 2) {
      throw new UnrecoverableError(
        '컬러로 출력하려면 프린터 Box에 PLA 필라멘트가 2개 이상 꽂혀 있어야 합니다.',
      );
    }
    this.logger.log(
      `[${data.printTaskId}] 컬러 슬라이싱: ${slots.map(({ slot, color, tool }) => `${slot + 1}번 ${color}(T${tool})`).join(', ')}`,
    );
    const glb = await this.filesService.downloadBuffer(colorSourceKey);
    return this.slicerService.sliceColor(
      glb,
      slots,
      String(data.printTaskId),
      data.sizeMm ?? MODEL_SIZE_MM,
      data.support,
      data.settings,
    );
  }

  // 파이프라인 완료는 프린터로 보낸 시점이다. 실제 완료는 QueueService가 프린터 상태로 갱신한다.
  @OnWorkerEvent('completed')
  async onCompleted(job: Job<PrintJobData>): Promise<void> {
    await this.removeWorkFiles(job.data);
  }

  // 취소(CANCELLED)된 행을 실패로 덮어쓰지 않도록 PRINTING인 행만 갱신한다.
  @OnWorkerEvent('failed')
  async onFailed(
    job: Job<PrintJobData> | undefined,
    error: Error,
  ): Promise<void> {
    if (!job) return;
    // 재시도가 남아 있으면 아직 진행 중이다(UnrecoverableError는 바로 최종 실패).
    const final =
      error instanceof UnrecoverableError ||
      job.attemptsMade >= (job.opts.attempts ?? 1);
    if (!final) return;
    await this.printTasks.update(
      { id: job.data.printTaskId, status: 'PRINTING' },
      { status: 'FAILED', failureReason: error.message, stoppedAt: new Date() },
    );
    await this.removeWorkFiles(job.data);
  }

  /** 중간 산출물(SCAD/STL/G-code)을 지운다. STL은 MinIO에 올라가 있다. */
  private async removeWorkFiles(data: PrintJobData): Promise<void> {
    await Promise.all(
      [data.scadPath, data.stlPath, data.gcodePath]
        .filter((file): file is string => Boolean(file))
        .map((file) => fs.rm(file, { force: true })),
    );
  }

  /** 사용자가 취소하지 않았는지(PRINTING인지). */
  private async isStillPrinting(printTaskId: number): Promise<boolean> {
    const current = await this.printTasks.findOne({
      where: { id: printTaskId },
      select: { id: true, status: true },
    });
    return current?.status === 'PRINTING';
  }

  private async updateProgress(
    printTaskId: number,
    stage: PrintJobData['stage'],
  ): Promise<void> {
    await this.printTasks.update(printTaskId, {
      progress: STAGE_PROGRESS[stage],
    });
  }
}
