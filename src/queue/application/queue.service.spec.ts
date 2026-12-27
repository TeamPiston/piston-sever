import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Queue } from 'bullmq';
import type { Repository } from 'typeorm';
import type { FilesService } from '../../files/application/files.service';
import type { PrinterService } from '../../printer/application/printer.service';
import type { SlicerService } from '../../slicer/application/slicer.service';
import type { ArtworkService } from '../../artwork/application/artwork.service';
import type { User } from '../../user/entities/user.entity';
import type { PrintTask } from '../entities/print-task.entity';
import { historyPatch, printTaskPatch, QueueService } from './queue.service';

/** SET NX/EX, INCR/DECR/EXPIRE, DEL만 흉내 내는 인메모리 Redis. */
function fakeRedis() {
  const store = new Map<string, string>();
  return {
    store,
    set: jest.fn((key: string, value: string, ...args: unknown[]) => {
      if (args.includes('NX') && store.has(key)) return Promise.resolve(null);
      store.set(key, value);
      return Promise.resolve('OK');
    }),
    incr: jest.fn((key: string) => {
      const next = Number(store.get(key) ?? 0) + 1;
      store.set(key, String(next));
      return Promise.resolve(next);
    }),
    decr: jest.fn((key: string) => {
      const next = Number(store.get(key) ?? 0) - 1;
      store.set(key, String(next));
      return Promise.resolve(next);
    }),
    expire: jest.fn(() => Promise.resolve(1)),
    del: jest.fn((key: string) => Promise.resolve(Number(store.delete(key)))),
  };
}

describe('QueueService 출력 대상 프린터', () => {
  const userId = '7';
  let queue: { add: jest.Mock; getJob: jest.Mock; client: Promise<unknown> };
  let redis: ReturnType<typeof fakeRedis>;
  let env: Record<string, string>;
  let users: { findOne: jest.Mock };
  let printTasks: {
    create: jest.Mock;
    save: jest.Mock;
    findOne: jest.Mock;
    update: jest.Mock;
    find: jest.Mock;
    count: jest.Mock;
  };
  let printerService: {
    findOneOwned: jest.Mock;
    cancel: jest.Mock;
    cancelOnPrinter: jest.Mock;
    getJob: jest.Mock;
    getJobResult: jest.Mock;
    getColorSlots: jest.Mock;
    isReachable: jest.Mock;
  };
  let filesService: { exists: jest.Mock; downloadBuffer: jest.Mock };
  let slicerService: { paintForPreview: jest.Mock };
  let service: QueueService;
  let artworkService: { findModel: jest.Mock };

  beforeEach(() => {
    redis = fakeRedis();
    env = {};
    queue = {
      add: jest.fn(),
      getJob: jest.fn(),
      client: Promise.resolve(redis),
    };
    users = {
      findOne: jest.fn(() =>
        Promise.resolve({ email: 'Piston.User@gmail.com' }),
      ),
    };
    printTasks = {
      create: jest.fn((row: Partial<PrintTask>) => row),
      save: jest.fn((row: Partial<PrintTask>) =>
        Promise.resolve({ ...row, id: 1 }),
      ),
      findOne: jest.fn(),
      update: jest.fn(),
      find: jest.fn(() => Promise.resolve([])),
      count: jest.fn(() => Promise.resolve(0)),
    };
    printerService = {
      findOneOwned: jest.fn(() =>
        Promise.resolve({ printerId: '3', name: '학교 Qidi' }),
      ),
      cancel: jest.fn(),
      cancelOnPrinter: jest.fn(),
      getJob: jest.fn(),
      getJobResult: jest.fn(),
      getColorSlots: jest.fn(),
      isReachable: jest.fn(() => Promise.resolve(true)),
    };
    filesService = {
      exists: jest.fn(() => Promise.resolve(true)),
      downloadBuffer: jest.fn(() => Promise.resolve(Buffer.from('glb'))),
    };
    artworkService = {
      findModel: jest.fn(() =>
        Promise.resolve({ ownerId: '9', meshyTaskId: 'owner-task' }),
      ),
    };
    slicerService = {
      paintForPreview: jest.fn(() => new Uint8Array([0, 1, 1])),
    };
    service = new QueueService(
      queue as unknown as Queue,
      printTasks as unknown as Repository<PrintTask>,
      printerService as unknown as PrinterService,
      filesService as unknown as FilesService,
      slicerService as unknown as SlicerService,
      {
        get: (key: string, fallback: unknown) => env[key] ?? fallback,
      } as ConfigService,
      artworkService as unknown as ArtworkService,
      users as unknown as Repository<User>,
    );
  });

  it('진행 중인 출력이 있으면 409, 작업을 만들지 않는다', async () => {
    printTasks.count.mockResolvedValueOnce(1);

    await expect(service.createPrintTask(userId, '컵')).rejects.toThrow(
      ConflictException,
    );
    expect(queue.add).not.toHaveBeenCalled();
    expect(redis.store.has(`print-create:${userId}`)).toBe(false);
  });

  it('Gmail 별칭을 같은 사람으로 보고 하루 한도를 넘으면 429', async () => {
    env.PRINT_DAILY_LIMIT = '2';
    await service.createPrintTask(userId, '컵');
    users.findOne.mockResolvedValueOnce({ email: 'pistonuser+2@gmail.com' });
    await service.createPrintTask('8', '컵');
    users.findOne.mockResolvedValueOnce({ email: 'p.istonuser@gmail.com' });

    await expect(service.createPrintTask('9', '컵')).rejects.toMatchObject({
      status: 429,
    });
    expect(queue.add).toHaveBeenCalledTimes(2);
    expect(redis.store.get('print-daily:pistonuser@gmail.com')).toBe('2');
  });

  it('작업 등록이 실패하면 하루 횟수를 되돌리고 잠금을 푼다', async () => {
    queue.add.mockRejectedValueOnce(new Error('redis down'));

    await expect(service.createPrintTask(userId, '컵')).rejects.toThrow(
      'redis down',
    );
    expect(redis.store.get('print-daily:pistonuser@gmail.com')).toBe('0');
    expect(redis.store.has(`print-create:${userId}`)).toBe(false);
  });

  it('허용 목록이 있으면 목록에 없는 사람은 403', async () => {
    env.PRINT_ALLOWED_EMAILS = 'teacher@school.kr, piston.user+admin@gmail.com';
    await service.createPrintTask(userId, '컵');
    users.findOne.mockResolvedValueOnce({ email: 'other@gmail.com' });

    await expect(service.createPrintTask('8', '컵')).rejects.toMatchObject({
      status: 403,
    });
  });

  it('Feed 공개 작품은 작성자 경로의 모델로 출력하고, meshyTaskId와 함께 보내면 400', async () => {
    await service.createPrintTask(userId, '고양이', { artworkId: '5' });

    expect(artworkService.findModel).toHaveBeenCalledWith('5');
    expect(queue.add).toHaveBeenLastCalledWith(
      'print-job',
      expect.objectContaining({ sourceKey: 'meshy/9/owner-task.stl' }),
      expect.anything(),
    );
    await expect(
      service.createPrintTask(userId, '고양이', {
        artworkId: '5',
        meshyTaskId: 'abc-1',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('printerId가 있으면 소유를 확인하고 job과 PrintTask에 프린터를 남긴다', async () => {
    await service.createPrintTask(userId, '거치대', { printerId: '3' });

    expect(printerService.findOneOwned).toHaveBeenCalledWith(userId, '3');
    expect(printTasks.create).toHaveBeenCalledWith(
      expect.objectContaining({ printerName: '학교 Qidi' }),
    );
    expect(queue.add).toHaveBeenCalledWith(
      'print-job',
      expect.objectContaining({ printerId: '3' }),
      expect.anything(),
    );
  });

  it('printerId가 없으면 기본 프린터로 보낸다', async () => {
    await service.createPrintTask(userId, '거치대');

    expect(printerService.findOneOwned).not.toHaveBeenCalled();
    expect(queue.add).toHaveBeenCalledWith(
      'print-job',
      expect.objectContaining({ printerId: undefined }),
      expect.anything(),
    );
  });

  it('남의 프린터면 작업을 만들지 않는다', async () => {
    printerService.findOneOwned.mockRejectedValue(new NotFoundException());

    await expect(
      service.createPrintTask(userId, '거치대', { printerId: '9' }),
    ).rejects.toThrow(NotFoundException);
    expect(printTasks.save).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('meshyTaskId가 있으면 본인 Meshy STL을 출력 원본으로 넘긴다', async () => {
    await service.createPrintTask(userId, '고양이', { meshyTaskId: 'abc-1' });

    expect(filesService.exists).toHaveBeenCalledWith('meshy/7/abc-1.stl');
    expect(queue.add).toHaveBeenCalledWith(
      'print-job',
      expect.objectContaining({ sourceKey: 'meshy/7/abc-1.stl' }),
      expect.anything(),
    );
  });

  it('프린터에 닿지 않으면 작업을 만들지 않고 503', async () => {
    printerService.isReachable.mockResolvedValue(false);

    await expect(service.createPrintTask(userId, '거치대')).rejects.toThrow(
      ServiceUnavailableException,
    );
    expect(printTasks.save).not.toHaveBeenCalled();
  });

  it('단색 칸은 꽂힌 PLA 칸만 고를 수 있고, 요청 옵션을 저장해 큐로 넘긴다', async () => {
    printerService.getColorSlots.mockResolvedValue([
      { slot: 0, inserted: true, material: 'PLA', color: '#FFFFFF' },
      { slot: 3, inserted: true, material: 'PLA', color: '#000000' },
    ]);
    await expect(
      service.createPrintTask(userId, '거치대', { slot: 2 }),
    ).rejects.toThrow(BadRequestException);

    await service.createPrintTask(userId, '거치대', {
      slot: 3,
      sizeMm: 50,
      support: true,
    });
    expect(printTasks.create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        requestOptions: { slot: 3, sizeMm: 50, support: true },
      }),
    );
    expect(queue.add).toHaveBeenLastCalledWith(
      'print-job',
      expect.objectContaining({ slot: 3, sizeMm: 50, support: true }),
      expect.anything(),
    );
  });

  it('내 출력 하나를 조회하고, 없거나 남의 것이면 404', async () => {
    const row = { id: 2, status: 'FAILED', failureReason: '노즐 막힘' };
    printTasks.findOne.mockResolvedValueOnce(row);
    await expect(service.getPrintTask(userId, 2)).resolves.toEqual({
      ...row,
      printerReachable: null,
    });
    expect(printTasks.findOne).toHaveBeenLastCalledWith({
      where: { id: 2, userId },
    });

    printTasks.findOne.mockResolvedValueOnce(null);
    await expect(service.getPrintTask(userId, 2)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('끝난 출력은 처음 옵션 그대로 다시 출력하고, 출력 중이면 409', async () => {
    printTasks.findOne.mockResolvedValueOnce({ id: 1, status: 'PRINTING' });
    await expect(service.retryPrintTask(userId, 1)).rejects.toThrow(
      ConflictException,
    );

    printTasks.findOne.mockResolvedValueOnce({
      id: 1,
      status: 'FAILED',
      artworkName: '고양이',
      requestOptions: { meshyTaskId: 'abc-1', sizeMm: 60 },
    });
    await service.retryPrintTask(userId, 1);
    expect(queue.add).toHaveBeenLastCalledWith(
      'print-job',
      expect.objectContaining({
        prompt: '고양이',
        sourceKey: 'meshy/7/abc-1.stl',
        sizeMm: 60,
      }),
      expect.anything(),
    );
  });

  it('백그라운드 동기화는 출력 중인 모든 작업을 프린터 상태로 갱신한다', async () => {
    printTasks.find.mockResolvedValue([
      {
        id: 1,
        userId,
        status: 'PRINTING',
        jobId: 'j',
        estimatedSeconds: 7200,
        createdAt: new Date(),
      },
    ]);
    queue.getJob.mockResolvedValue({ data: { stage: 'done' } });
    printerService.getJob.mockResolvedValue({
      state: 'printing',
      filename: '1.gcode',
      progress: 0.5,
      printDurationSec: 100,
      message: '',
    });

    await service.syncPrintingTasks();

    expect(printTasks.update).toHaveBeenCalledWith(
      { id: 1, status: 'PRINTING' },
      // 경과 시간(100초)이 아니라 슬라이서 예상 시간(2시간)의 남은 절반
      expect.objectContaining({ progress: 50, remainingMinutes: 60 }),
    );
  });

  it('컬러 미리보기는 출력과 같은 Box 칸으로 칠한 결과를 돌려준다', async () => {
    printerService.getColorSlots.mockResolvedValue([
      { slot: 0, inserted: true, material: 'PLA', color: '#FFFFFF' },
      { slot: 3, inserted: true, material: 'PLA', color: '#000000' },
    ]);

    await expect(
      service.colorPreview(userId, { meshyTaskId: 'abc-1' }),
    ).resolves.toEqual({
      palette: [
        { slot: 0, color: '#FFFFFF' },
        { slot: 3, color: '#000000' },
      ],
      labels: Buffer.from([0, 1, 1]).toString('base64'),
    });
    expect(filesService.downloadBuffer).toHaveBeenCalledWith(
      'meshy/7/abc-1.glb',
    );

    // 색 또렷하게는 출력과 같은 칠하기로 넘긴다.
    await service.colorPreview(
      userId,
      { meshyTaskId: 'abc-1' },
      undefined,
      true,
    );
    expect(slicerService.paintForPreview).toHaveBeenLastCalledWith(
      expect.any(Buffer),
      expect.any(Array),
      true,
    );
  });

  it('컬러 미리보기: 색 정보가 없으면 404, Box PLA가 2개 미만이면 400', async () => {
    filesService.exists.mockResolvedValueOnce(false);
    await expect(
      service.colorPreview(userId, { meshyTaskId: 'abc-1' }),
    ).rejects.toThrow(NotFoundException);
    printerService.getColorSlots.mockResolvedValue([
      { slot: 0, inserted: true, material: 'PLA', color: '#FFFFFF' },
    ]);
    await expect(
      service.colorPreview(userId, { meshyTaskId: 'abc-1' }),
    ).rejects.toThrow(BadRequestException);
    expect(slicerService.paintForPreview).not.toHaveBeenCalled();
  });

  it('컬러 출력은 본인 Meshy GLB를 색 원본으로 넘긴다', async () => {
    await service.createPrintTask(userId, '캐릭터', {
      meshyTaskId: 'abc-1',
      colorMode: 'multi',
    });

    expect(filesService.exists).toHaveBeenCalledWith('meshy/7/abc-1.glb');
    expect(queue.add).toHaveBeenCalledWith(
      'print-job',
      expect.objectContaining({ colorSourceKey: 'meshy/7/abc-1.glb' }),
      expect.anything(),
    );
  });

  it('색 정보(GLB)가 없거나 Meshy 모델이 아니면 컬러 출력을 거절한다', async () => {
    filesService.exists.mockImplementation((key: string) =>
      Promise.resolve(key.endsWith('.stl')),
    );
    await expect(
      service.createPrintTask(userId, '캐릭터', {
        meshyTaskId: 'abc-1',
        colorMode: 'multi',
      }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.createPrintTask(userId, '캐릭터', { colorMode: 'multi' }),
    ).rejects.toThrow(BadRequestException);
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('본인 경로에 Meshy STL이 없으면 404이고 작업을 만들지 않는다', async () => {
    filesService.exists.mockResolvedValue(false);

    await expect(
      service.createPrintTask(userId, '고양이', { meshyTaskId: 'other' }),
    ).rejects.toThrow(NotFoundException);
    expect(printTasks.save).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
  });

  it.each([
    ['3', 'cancelOnPrinter'],
    [undefined, 'cancel'],
  ] as const)(
    '출력 중 취소는 job의 프린터(%s)로 보낸다',
    async (printerId, method) => {
      printTasks.findOne.mockResolvedValue({
        id: 1,
        status: 'PRINTING',
        jobId: 'j',
      });
      queue.getJob.mockResolvedValue({
        getState: () => Promise.resolve('active'),
        data: { stage: 'printing', printerId },
      });
      printerService.getJob.mockResolvedValue({
        state: 'printing',
        filename: '1.gcode',
      });

      await service.cancelPrintTask(userId, 1);

      expect(printerService[method]).toHaveBeenCalledTimes(1);
      expect(printTasks.update).toHaveBeenCalledWith(
        1,
        expect.objectContaining({ status: 'CANCELLED' }),
      );
    },
  );

  it('내 파일을 올리는 중에 취소하면 프린터의 앞사람 출력은 멈추지 않는다', async () => {
    printTasks.findOne.mockResolvedValue({
      id: 1,
      status: 'PRINTING',
      jobId: 'j',
    });
    queue.getJob.mockResolvedValue({
      getState: () => Promise.resolve('active'),
      data: { stage: 'printing' },
    });
    printerService.getJob.mockResolvedValue({
      state: 'printing',
      filename: '2.gcode',
    });

    await service.cancelPrintTask(userId, 1);

    expect(printerService.cancel).not.toHaveBeenCalled();
    expect(printTasks.update).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ status: 'CANCELLED' }),
    );
  });

  describe('판을 치웠다는 확인', () => {
    beforeEach(() => {
      Object.assign(printerService, {
        resetFinishedJob: jest.fn(() => Promise.resolve()),
      });
    });
    const reset = () =>
      (printerService as unknown as { resetFinishedJob: jest.Mock })
        .resetFinishedJob;

    it('프린터에 남은 끝난 출력이 내 작업이면 기록을 지운다', async () => {
      printTasks.findOne.mockResolvedValue({ id: 1, status: 'COMPLETED' });
      printerService.getJob.mockResolvedValue({
        state: 'complete',
        filename: '1.gcode',
      });

      await service.confirmBedCleared(userId, 1);

      expect(reset()).toHaveBeenCalledWith(userId, undefined);
    });

    it('남은 출력물이 다른 작업이거나 아직 출력 중이면 409', async () => {
      printTasks.findOne.mockResolvedValue({ id: 1, status: 'COMPLETED' });
      printerService.getJob.mockResolvedValue({
        state: 'complete',
        filename: '2.gcode',
      });
      await expect(service.confirmBedCleared(userId, 1)).rejects.toThrow(
        ConflictException,
      );
      printerService.getJob.mockResolvedValue({
        state: 'printing',
        filename: '1.gcode',
      });
      await expect(service.confirmBedCleared(userId, 1)).rejects.toThrow(
        ConflictException,
      );
      expect(reset()).not.toHaveBeenCalled();
    });

    it('작업 없이 확인은 관리자만 할 수 있다', async () => {
      printerService.getJob.mockResolvedValue({
        state: 'cancelled',
        filename: '5.gcode',
      });
      await expect(service.confirmBedCleared(userId)).rejects.toMatchObject({
        status: 403,
      });
      env.PRINT_ADMIN_EMAILS = 'pistonuser@gmail.com';
      await service.confirmBedCleared(userId);
      expect(reset()).toHaveBeenCalledWith(userId, undefined);
    });
  });

  it('프린터로 보낸 작업은 프린터 진행 상황으로 진행률과 남은 시간을 갱신한다', async () => {
    printTasks.findOne.mockResolvedValue({
      id: 1,
      userId,
      status: 'PRINTING',
      jobId: 'j',
      progress: 70,
    });
    queue.getJob.mockResolvedValue({ data: { stage: 'done' } });
    printerService.getJob.mockResolvedValue({
      state: 'printing',
      filename: '1.gcode',
      progress: 0.25,
      printDurationSec: 600,
      message: '',
    });

    const task = await service.getCurrentPrintTask(userId);

    expect(task).toMatchObject({ progress: 25, remainingMinutes: 30 });
    expect(printTasks.update).toHaveBeenCalledWith(
      { id: 1, status: 'PRINTING' },
      expect.objectContaining({ progress: 25 }),
    );
  });

  it('프린터에 닿지 않으면 저장된 값을 그대로 돌려준다', async () => {
    const row = { id: 1, userId, status: 'PRINTING', jobId: 'j' };
    printTasks.findOne.mockResolvedValue(row);
    queue.getJob.mockResolvedValue({ data: { stage: 'done' } });
    printerService.getJob.mockRejectedValue(new Error('timeout'));

    await expect(service.getCurrentPrintTask(userId)).resolves.toEqual({
      ...row,
      printerReachable: false,
    });
    expect(printTasks.update).not.toHaveBeenCalled();
  });

  it('프린터에 닿으면 마지막 동기화 시각을 남기고 연결됨으로 돌려준다', async () => {
    printTasks.findOne.mockResolvedValue({
      id: 1,
      userId,
      status: 'PRINTING',
      jobId: 'j',
    });
    queue.getJob.mockResolvedValue({ data: { stage: 'done' } });
    printerService.getJob.mockResolvedValue({
      state: 'printing',
      filename: '1.gcode',
      progress: 0.5,
      printDurationSec: 100,
      message: '',
    });

    const task = await service.getCurrentPrintTask(userId);

    expect(task?.printerReachable).toBe(true);
    expect(task?.syncedAt).toBeInstanceOf(Date);
    const [, changes] = printTasks.update.mock.lastCall as [
      unknown,
      { syncedAt?: unknown },
    ];
    expect(changes.syncedAt).toBeInstanceOf(Date);
  });

  it('프린터가 다른 파일을 출력 중이면 취소해도 프린터는 멈추지 않는다', async () => {
    printTasks.findOne.mockResolvedValue({
      id: 1,
      status: 'PRINTING',
      jobId: 'j',
    });
    queue.getJob.mockResolvedValue({
      getState: () => Promise.resolve('completed'),
      data: { stage: 'done' },
    });
    printerService.getJob.mockResolvedValue({
      state: 'printing',
      filename: '2.gcode',
      progress: 0.1,
      printDurationSec: 10,
      message: '',
    });

    await service.cancelPrintTask(userId, 1);

    expect(printerService.cancel).not.toHaveBeenCalled();
  });

  it('프린터가 이 작업을 출력 중이면 취소 시 프린터를 멈춘다', async () => {
    printTasks.findOne.mockResolvedValue({
      id: 1,
      status: 'PRINTING',
      jobId: 'j',
    });
    queue.getJob.mockResolvedValue({
      getState: () => Promise.resolve('completed'),
      data: { stage: 'done' },
    });
    printerService.getJob.mockResolvedValue({
      state: 'printing',
      filename: '1.gcode',
      progress: 0.1,
      printDurationSec: 10,
      message: '',
    });

    await service.cancelPrintTask(userId, 1);

    expect(printerService.cancel).toHaveBeenCalledTimes(1);
  });
  it('출력이 끝나 프린터가 파일을 비웠으면 프린터 기록으로 완료 처리한다', async () => {
    const createdAt = new Date('2026-12-21T06:14:00Z');
    printTasks.findOne.mockResolvedValue({
      id: 1,
      userId,
      status: 'PRINTING',
      jobId: 'j',
      progress: 91,
      createdAt,
    });
    queue.getJob.mockResolvedValue({ data: { stage: 'done' } });
    printerService.getJob.mockResolvedValue({
      state: 'standby',
      filename: '',
      progress: 0,
      printDurationSec: 0,
      message: '',
    });
    printerService.getJobResult.mockResolvedValue('completed');

    const task = await service.getCurrentPrintTask(userId);

    expect(printerService.getJobResult).toHaveBeenCalledWith(
      userId,
      undefined,
      '1.gcode',
      createdAt,
    );
    expect(task).toMatchObject({ status: 'COMPLETED', progress: 100 });
  });
});

describe('printTaskPatch', () => {
  const job = (state: string, filename = '1.gcode') => ({
    state,
    filename,
    progress: 0.5,
    printDurationSec: 60,
    message: 'Heater extruder not heating',
  });

  it.each([
    ['complete', 'COMPLETED'],
    ['cancelled', 'CANCELLED'],
    ['error', 'FAILED'],
  ])('프린터 %s → %s', (state, status) => {
    expect(printTaskPatch(job(state), '1.gcode')).toMatchObject({ status });
  });

  it('슬라이서 예상 시간이 있으면 남은 시간을 그것으로 계산한다', () => {
    // 경과 시간 기준이면 60초/0.5 → 1분 남음, 예상 시간(2시간) 기준이면 60분 남음
    expect(printTaskPatch(job('printing'), '1.gcode', 7200)).toMatchObject({
      progress: 50,
      remainingMinutes: 60,
    });
  });

  it('오류면 프린터 메시지를 실패 이유로 남긴다', () => {
    expect(printTaskPatch(job('error'), '1.gcode')).toMatchObject({
      failureReason: 'Heater extruder not heating',
    });
  });

  it('프린터가 다른 파일로 넘어갔으면 여기서는 판단하지 않는다(기록으로 판단)', () => {
    expect(printTaskPatch(job('printing', '2.gcode'), '1.gcode')).toBeNull();
    expect(printTaskPatch(job('standby', ''), '1.gcode')).toBeNull();
  });

  it('진행 상황을 알 수 없는 프린터는 완료로 본다', () => {
    expect(printTaskPatch(null, '1.gcode')).toMatchObject({
      status: 'COMPLETED',
    });
  });
});

describe('historyPatch', () => {
  it.each([
    ['completed', 'COMPLETED'],
    ['cancelled', 'CANCELLED'],
    ['error', 'FAILED'],
    ['klippy_shutdown', 'FAILED'],
  ])('기록 %s → %s', (result, status) => {
    expect(historyPatch(result)).toMatchObject({ status });
  });

  it('진행 중이거나 기록이 없으면 바꾸지 않는다', () => {
    expect(historyPatch('in_progress')).toBeNull();
    expect(historyPatch(null)).toBeNull();
  });
});
