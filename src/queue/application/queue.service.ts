import { InjectQueue } from '@nestjs/bullmq';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
  OnModuleDestroy,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { randomUUID } from 'crypto';
import Redis from 'ioredis';
import { Repository } from 'typeorm';
import { ArtworkService } from '../../artwork/application/artwork.service';
import { canonicalEmail } from '../../auth/canonical-email';
import { FilesService } from '../../files/application/files.service';
import { PrinterService } from '../../printer/application/printer.service';
import { SlicerService } from '../../slicer/application/slicer.service';
import type { PrinterJob } from '../../printer/domain/ports/printer.port';
import { User } from '../../user/entities/user.entity';
import { PrintRequestOptions, PrintTask } from '../entities/print-task.entity';
import {
  PRINT_PIPELINE_QUEUE,
  PrintJobData,
} from '../infrastructure/print-job.processor';

/**
 * BullMQ 출력 파이프라인 큐에 작업을 등록하고, PrintTask(DB)와 작업 상태를
 * 동기화하여 조회/취소를 제공하는 서비스.
 */
@Injectable()
export class QueueService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(QueueService.name);
  private syncTimer: ReturnType<typeof setInterval> | undefined;
  private syncing = false;

  constructor(
    @InjectQueue(PRINT_PIPELINE_QUEUE) private readonly queue: Queue,
    @InjectRepository(PrintTask)
    private readonly printTasks: Repository<PrintTask>,
    private readonly printerService: PrinterService,
    private readonly filesService: FilesService,
    private readonly slicerService: SlicerService,
    private readonly configService: ConfigService,
    private readonly artworkService: ArtworkService,
    @InjectRepository(User)
    private readonly users: Repository<User>,
  ) {}

  /**
   * 출력할 Meshy 모델 경로(확장자 제외): 본인 모델(meshyTaskId) 또는 Feed 공개 작품(artworkId).
   * 둘 다 없으면 null(작품명으로 SCAD 생성).
   */
  async modelBase(
    userId: string,
    { meshyTaskId, artworkId }: { meshyTaskId?: string; artworkId?: string },
  ): Promise<string | null> {
    if (meshyTaskId && artworkId) {
      throw new BadRequestException(
        'meshyTaskId와 artworkId 중 하나만 보내 주세요.',
      );
    }
    if (artworkId) {
      const model = await this.artworkService.findModel(artworkId);
      return `meshy/${model.ownerId}/${model.meshyTaskId}`;
    }
    return meshyTaskId ? `meshy/${userId}/${meshyTaskId}` : null;
  }

  /**
   * 마이페이지를 열지 않아도 출력 중인 작업을 프린터 상태로 주기적으로 갱신한다.
   * PRINT_SYNC_INTERVAL_MS(기본 60초), 0이면 끈다.
   */
  onApplicationBootstrap(): void {
    const interval = Number(
      this.configService.get<string>('PRINT_SYNC_INTERVAL_MS', '60000'),
    );
    if (!(interval > 0)) return;
    this.syncTimer = setInterval(() => void this.syncPrintingTasks(), interval);
  }

  onModuleDestroy(): void {
    clearInterval(this.syncTimer);
  }

  /** 출력 중(PRINTING)인 모든 작업을 프린터 상태로 갱신한다. 앞선 갱신이 안 끝났으면 건너뛴다. */
  async syncPrintingTasks(): Promise<void> {
    if (this.syncing) return;
    this.syncing = true;
    try {
      const tasks = await this.printTasks.find({
        where: { status: 'PRINTING' },
      });
      for (const task of tasks) await this.syncWithPrinter(task);
    } catch (error) {
      this.logger.warn(`출력 상태 동기화 실패: ${(error as Error).message}`);
    } finally {
      this.syncing = false;
    }
  }

  /**
   * PrintTask 행을 생성하고, 고유 jobId로 'generate' 단계의 출력 파이프라인
   * 작업을 큐에 등록한다. meshyTaskId가 있으면 SCAD를 만들지 않고 그 Meshy STL을 출력한다. jobId는 채팅 등 기존 소비자와의 호환을 위해 별도로 반환한다.
   */
  async createPrintTask(
    userId: string,
    artworkName: string,
    options: PrintRequestOptions = {},
  ): Promise<{ printTask: PrintTask; jobId: string }> {
    const { printerId, meshyTaskId, artworkId, colorMode, slot } = options;
    // 본인 프린터인지 요청 시점에 확인한다(없으면 404, 남의 것이면 403).
    const printer = printerId
      ? await this.printerService.findOneOwned(userId, printerId)
      : null;
    // 본인 모델은 본인 경로(meshy/{userId}/)에서만 찾고, 남의 모델은 Feed에 공개된 작품만 출력할 수 있다.
    const base = await this.modelBase(userId, { meshyTaskId, artworkId });
    const sourceKey = base ? `${base}.stl` : undefined;
    if (sourceKey && !(await this.filesService.exists(sourceKey))) {
      throw new NotFoundException('출력할 Meshy 모델을 찾을 수 없습니다.');
    }
    // 컬러 출력은 텍스처가 있는 GLB(색 있는 Meshy 모델)로만 할 수 있다.
    const colorSourceKey =
      colorMode === 'multi' && base ? `${base}.glb` : undefined;
    if (colorMode === 'multi') {
      if (!colorSourceKey) {
        throw new BadRequestException(
          '컬러 출력은 Meshy 모델(meshyTaskId 또는 artworkId)로만 할 수 있습니다.',
        );
      }
      if (!(await this.filesService.exists(colorSourceKey))) {
        throw new BadRequestException(
          '이 모델에는 색 정보가 없어 컬러로 출력할 수 없습니다.',
        );
      }
    }
    // 프린터에 닿지 않으면(중계 노트북 꺼짐 등) 작업을 만들기 전에 알린다.
    if (!(await this.printerService.isReachable(userId, printerId))) {
      throw new ServiceUnavailableException(
        '프린터에 연결할 수 없습니다. 프린터실 중계 노트북이 켜져 있는지 확인해 주세요.',
      );
    }
    if (colorMode !== 'multi' && slot !== undefined) {
      const slots = await this.printerService.getColorSlots(userId, printerId);
      if (!slots.some((candidate) => candidate.slot === slot)) {
        throw new BadRequestException(
          `Box ${slot + 1}번 칸에 꽂힌 PLA 필라멘트가 없습니다.`,
        );
      }
    }
    const quota = await this.reservePrint(userId);
    try {
      return await this.enqueuePrint(userId, artworkName, options, {
        printer,
        sourceKey,
        colorSourceKey,
      });
    } catch (error) {
      await quota.refund();
      throw error;
    } finally {
      await quota.unlock();
    }
  }

  /**
   * 학교 프린터 남용 방지: 허용 목록(PRINT_ALLOWED_EMAILS, 비우면 모두), 1인당 진행 중 1건,
   * 같은 사람(Gmail 별칭·재가입 포함) 하루 PRINT_DAILY_LIMIT건(기본 3).
   * 작업을 만들지 못하면 refund로 하루 횟수를 되돌리고, 작업 행을 만든 뒤 unlock한다.
   */
  private async reservePrint(
    userId: string,
  ): Promise<{ refund: () => Promise<void>; unlock: () => Promise<void> }> {
    const user = await this.users.findOne({ where: { userId } });
    if (!user) throw new NotFoundException('사용자를 찾을 수 없습니다.');
    const email = canonicalEmail(user.email);
    const allowed = this.configService
      .get<string>('PRINT_ALLOWED_EMAILS', '')
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map(canonicalEmail);
    if (allowed.length > 0 && !allowed.includes(email)) {
      throw new ForbiddenException(
        '출력 권한이 없습니다. 관리자에게 출력 권한을 요청해 주세요.',
      );
    }

    const redis = (await this.queue.client) as unknown as Redis;
    // 동시에 두 번 눌러도 진행 중 1건 확인과 작업 생성 사이에 끼어들지 못하게 잠근다.
    const lockKey = `print-create:${userId}`;
    if (!(await redis.set(lockKey, '1', 'EX', 30, 'NX'))) {
      throw new ConflictException('출력 요청을 처리하는 중입니다.');
    }
    const unlock = async () => {
      await redis.del(lockKey);
    };
    try {
      const active = await this.printTasks.count({
        where: { userId, status: 'PRINTING' },
      });
      if (active > 0) {
        throw new ConflictException(
          '이미 진행 중인 출력이 있습니다. 끝나거나 취소한 뒤 다시 요청해 주세요.',
        );
      }
      const limit = Number(this.configService.get('PRINT_DAILY_LIMIT')) || 3;
      const dailyKey = `print-daily:${email}`;
      const used = await redis.incr(dailyKey);
      if (used === 1) await redis.expire(dailyKey, 24 * 60 * 60);
      if (used > limit) {
        await redis.decr(dailyKey);
        throw new HttpException(
          `출력은 하루 ${limit}번까지 요청할 수 있습니다.`,
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      return {
        refund: async () => {
          await redis.decr(dailyKey);
        },
        unlock,
      };
    } catch (error) {
      await unlock();
      throw error;
    }
  }

  private async enqueuePrint(
    userId: string,
    artworkName: string,
    options: PrintRequestOptions,
    {
      printer,
      sourceKey,
      colorSourceKey,
    }: {
      printer: { printerId: string; name: string } | null;
      sourceKey?: string;
      colorSourceKey?: string;
    },
  ): Promise<{ printTask: PrintTask; jobId: string }> {
    const { colorMode, slot, sizeMm, support, settings } = options;
    const jobId = randomUUID();
    const printTask = await this.printTasks.save(
      this.printTasks.create({
        userId,
        artworkName,
        jobId,
        printerName: printer?.name ?? null,
        status: 'PRINTING',
        requestOptions: options,
      }),
    );

    await this.queue.add(
      'print-job',
      {
        printTaskId: printTask.id,
        userId,
        prompt: artworkName,
        printerId: printer?.printerId,
        sourceKey,
        colorSourceKey,
        slot: colorMode === 'multi' ? undefined : slot,
        sizeMm,
        support,
        settings,
        stage: 'generate',
      } satisfies PrintJobData,
      { jobId, attempts: 3, backoff: { type: 'exponential', delay: 3000 } },
    );

    return { printTask, jobId };
  }

  /** 끝난 출력을 처음과 같은 옵션으로 다시 출력한다. 아직 출력 중이면 409. */
  async retryPrintTask(
    userId: string,
    printTaskId: number,
  ): Promise<{ printTask: PrintTask; jobId: string }> {
    const previous = await this.printTasks.findOne({
      where: { id: printTaskId, userId },
    });
    if (!previous) {
      throw new NotFoundException(
        `출력 작업 ${printTaskId}를 찾을 수 없습니다.`,
      );
    }
    if (previous.status === 'PRINTING') {
      throw new ConflictException(
        '아직 출력 중인 작업은 다시 출력할 수 없습니다.',
      );
    }
    return this.createPrintTask(
      userId,
      previous.artworkName,
      previous.requestOptions ?? {},
    );
  }

  /**
   * jobId로 큐 작업을 조회해 현재 상태와 진행 단계, 실패 사유를 반환한다.
   * 작업이 존재하지 않으면 NotFoundException을 던진다.
   */
  async getJobStatus(jobId: string) {
    const job = await this.queue.getJob(jobId);
    if (!job) throw new NotFoundException(`Job ${jobId}를 찾을 수 없습니다.`);
    const status = await job.getState();
    return {
      jobId,
      status,
      stage: (job.data as PrintJobData).stage ?? 'generate',
      failedReason: job.failedReason ?? null,
    };
  }

  /**
   * 컬러로 출력하면 어떤 색이 될지 미리 계산한다. 출력과 같은 Box 칸·같은 칠하기를 쓴다.
   * labels는 GLB 삼각형 순서대로 palette 인덱스(1바이트씩, base64).
   */
  async colorPreview(
    userId: string,
    model: { meshyTaskId?: string; artworkId?: string },
    printerId?: string,
    vividColors = false,
  ): Promise<{ palette: { slot: number; color: string }[]; labels: string }> {
    const base = await this.modelBase(userId, model);
    const key = `${base}.glb`;
    if (!base || !(await this.filesService.exists(key))) {
      throw new NotFoundException('색 정보가 있는 모델을 찾을 수 없습니다.');
    }
    const slots = await this.printerService.getColorSlots(userId, printerId);
    if (slots.length < 2) {
      throw new BadRequestException(
        '컬러로 출력하려면 프린터 Box에 PLA 필라멘트가 2개 이상 꽂혀 있어야 합니다.',
      );
    }
    const labels = this.slicerService.paintForPreview(
      await this.filesService.downloadBuffer(key),
      slots,
      vividColors,
    );
    return {
      palette: slots.map(({ slot, color }) => ({ slot, color })),
      labels: Buffer.from(labels).toString('base64'),
    };
  }

  async getCurrentPrintTask(userId: string): Promise<PrintTaskView | null> {
    const printTask = await this.printTasks.findOne({
      where: { userId, status: 'PRINTING' },
      order: { createdAt: 'DESC' },
    });
    return printTask && this.syncWithPrinter(printTask);
  }

  /** 내 출력 하나. 끝난 출력의 결과(완료·실패·취소)를 알 때 쓴다. */
  async getPrintTask(userId: string, id: number): Promise<PrintTaskView> {
    const printTask = await this.printTasks.findOne({ where: { id, userId } });
    if (!printTask) {
      throw new NotFoundException(`출력 작업 ${id}를 찾을 수 없습니다.`);
    }
    return printTask.status === 'PRINTING'
      ? this.syncWithPrinter(printTask)
      : { ...printTask, printerReachable: null };
  }

  /**
   * 프린터로 보낸 작업은 프린터 상태로 진행률·남은 시간·완료 여부를 갱신한다.
   * 프린터에 닿지 않으면 마지막으로 저장된 값을 그대로 돌려준다.
   */
  private async syncWithPrinter(printTask: PrintTask): Promise<PrintTaskView> {
    const job = printTask.jobId
      ? await this.queue.getJob(printTask.jobId)
      : null;
    const data = job?.data as PrintJobData | undefined;
    // 아직 프린터로 보내지 않은 작업(생성·슬라이싱 중)은 연결 여부를 따지지 않는다.
    if (data?.stage !== 'done') return { ...printTask, printerReachable: null };

    const filename = `${printTask.id}.gcode`;
    let patch: Partial<PrintTask> | null;
    try {
      const printerJob = await this.printerService.getJob(
        printTask.userId,
        data.printerId,
      );
      // 슬라이서 예상 시간이 있으면 그것을 기준으로 남은 시간을 계산한다.
      patch = printTaskPatch(
        printerJob,
        filename,
        printTask.estimatedSeconds ?? null,
      );
      // 프린터가 이 파일을 떠났으면(끝난 뒤 standby 등) 프린터 기록으로 결과를 정한다.
      if (printerJob && printerJob.filename !== filename) {
        const result = await this.printerService.getJobResult(
          printTask.userId,
          data.printerId,
          filename,
          printTask.createdAt,
        );
        patch =
          result === undefined
            ? printerJob.filename
              ? FINISHED()
              : null
            : historyPatch(result);
      }
    } catch (error) {
      this.logger.warn(`프린터 상태 조회 실패: ${(error as Error).message}`);
      return { ...printTask, printerReachable: false };
    }
    const changes = { ...patch, syncedAt: new Date() };
    await this.printTasks.update(
      { id: printTask.id, status: 'PRINTING' },
      changes,
    );
    return { ...printTask, ...changes, printerReachable: true };
  }

  async cancelPrintTask(userId: string, printTaskId: number): Promise<void> {
    const printTask = await this.printTasks.findOne({
      where: { id: printTaskId, userId },
    });
    if (!printTask) {
      throw new NotFoundException(
        `출력 작업 ${printTaskId}를 찾을 수 없습니다.`,
      );
    }
    if (printTask.status !== 'PRINTING') {
      return;
    }

    const job = printTask.jobId
      ? await this.queue.getJob(printTask.jobId)
      : null;
    if (job) {
      const state = await job.getState();
      if (state === 'waiting' || state === 'delayed') {
        await job.remove();
      } else if (
        await this.isOnPrinter(userId, printTaskId, job.data as PrintJobData)
      ) {
        const { printerId } = job.data as PrintJobData;
        try {
          await (printerId
            ? this.printerService.cancelOnPrinter(userId, printerId)
            : this.printerService.cancel());
        } catch (error) {
          this.logger.warn(
            `프린터 취소 요청 실패: ${(error as Error).message}`,
          );
        }
      }
    }

    await this.printTasks.update(printTaskId, {
      status: 'CANCELLED',
      stoppedAt: new Date(),
    });
  }

  /**
   * 판을 치웠다는 확인. 프린터에 남은 끝난 출력이 이 작업일 때 작업 주인이 하거나,
   * printTaskId 없이 관리자(PRINT_ADMIN_EMAILS)가 기본 프린터에 한다. 그 뒤 기다리던 출력이 시작된다.
   */
  async confirmBedCleared(userId: string, printTaskId?: number): Promise<void> {
    let printerId: string | undefined;
    if (printTaskId === undefined) {
      const user = await this.users.findOne({ where: { userId } });
      const admins = this.configService
        .get<string>('PRINT_ADMIN_EMAILS', '')
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean)
        .map(canonicalEmail);
      if (!user || !admins.includes(canonicalEmail(user.email))) {
        throw new ForbiddenException('관리자만 확인할 수 있습니다.');
      }
    } else {
      const task = await this.printTasks.findOne({
        where: { id: printTaskId, userId },
      });
      if (!task) {
        throw new NotFoundException(
          `출력 작업 ${printTaskId}를 찾을 수 없습니다.`,
        );
      }
      if (task.status === 'PRINTING') {
        throw new ConflictException('아직 출력 중인 작업입니다.');
      }
      printerId = task.requestOptions?.printerId;
    }
    const printerJob = await this.printerService.getJob(userId, printerId);
    if (!printerJob || printerJob.state === 'standby') return;
    if (['printing', 'paused'].includes(printerJob.state)) {
      throw new ConflictException('프린터가 출력 중입니다.');
    }
    if (
      printTaskId !== undefined &&
      printerJob.filename !== `${printTaskId}.gcode`
    ) {
      throw new ConflictException('프린터에 남은 출력물은 이 작업이 아닙니다.');
    }
    await this.printerService.resetFinishedJob(userId, printerId);
  }

  /**
   * 프린터가 지금 이 작업 파일을 출력 중이면 true. 아직 올리는 중(printing 단계)이면 프린터는
   * 앞사람 출력을 하고 있을 수 있어 멈추지 않는다. 그 경우 처리기가 시작 전후로 취소를 확인한다.
   */
  private async isOnPrinter(
    userId: string,
    printTaskId: number,
    data: PrintJobData,
  ): Promise<boolean> {
    if (data.stage !== 'printing' && data.stage !== 'done') return false;
    try {
      const printerJob = await this.printerService.getJob(
        userId,
        data.printerId,
      );
      // 다른 사람의 다음 출력을 멈추지 않도록 파일명으로 확인한다.
      // 진행 상황을 알 수 없는 프린터는 보낸 뒤(done)에만 멈춘다.
      if (!printerJob) return data.stage === 'done';
      return (
        printerJob.filename === `${printTaskId}.gcode` &&
        ['printing', 'paused'].includes(printerJob.state)
      );
    } catch {
      return false;
    }
  }
}

const FINISHED = (): Partial<PrintTask> => ({
  status: 'COMPLETED',
  progress: 100,
  remainingMinutes: 0,
  stoppedAt: new Date(),
});

/**
 * 응답용 출력 작업. printerReachable: 프린터로 보낸 뒤 이번 조회에서 프린터에 닿았는지(보내기 전이거나 끝난 작업이면 null).
 */
export type PrintTaskView = PrintTask & { printerReachable: boolean | null };

/**
 * 프린터 상태를 PrintTask 변경으로 바꾼다. 바꿀 게 없으면 null.
 * - 진행 상황을 알 수 없는 프린터(null)는 보낸 시점에 완료로 본다.
 */
export function printTaskPatch(
  printerJob: PrinterJob | null,
  filename: string,
  estimatedSeconds: number | null = null,
): Partial<PrintTask> | null {
  if (!printerJob) return FINISHED();
  // 다른 파일로 넘어간 경우는 프린터 기록으로 판단한다(QueueService.syncWithPrinter).
  if (printerJob.filename !== filename) return null;
  switch (printerJob.state) {
    case 'printing':
    case 'paused': {
      const { progress, printDurationSec } = printerJob;
      // 슬라이서 예상 시간이 있으면 그것을 기준으로 한다. 실제 경과 시간으로 나누면 초반에
      // 시작 절차(필라멘트 투입·퍼지·예열) 시간 때문에 크게 부풀려진다.
      const remainingSec = estimatedSeconds
        ? estimatedSeconds * (1 - progress)
        : progress > 0
          ? (printDurationSec * (1 - progress)) / progress
          : 0;
      return {
        progress: Math.round(progress * 100),
        remainingMinutes: Math.round(remainingSec / 60),
        estimatedEndTime:
          progress > 0 || estimatedSeconds
            ? new Date(Date.now() + remainingSec * 1000).toISOString()
            : '',
      };
    }
    case 'complete':
      return FINISHED();
    case 'cancelled':
      return { status: 'CANCELLED', stoppedAt: new Date() };
    case 'error':
      return {
        status: 'FAILED',
        failureReason: printerJob.message || '프린터 오류로 출력이 멈췄습니다.',
        stoppedAt: new Date(),
      };
    default:
      return null;
  }
}

/** 프린터 기록의 최종 결과를 PrintTask 변경으로 바꾼다. 아직 진행 중이거나 기록이 없으면 null. */
export function historyPatch(result: string | null): Partial<PrintTask> | null {
  if (!result || result === 'in_progress') return null;
  if (result === 'completed') return FINISHED();
  if (result === 'cancelled') {
    return { status: 'CANCELLED', stoppedAt: new Date() };
  }
  return {
    status: 'FAILED',
    failureReason: `프린터가 출력을 끝내지 못했습니다(${result}).`,
    stoppedAt: new Date(),
  };
}
