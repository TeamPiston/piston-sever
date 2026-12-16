import { NotFoundException } from '@nestjs/common';
import type { Queue } from 'bullmq';
import type { Repository } from 'typeorm';
import type { FilesService } from '../../files/application/files.service';
import type { PrinterService } from '../../printer/application/printer.service';
import type { PrintTask } from '../entities/print-task.entity';
import { QueueService } from './queue.service';

describe('QueueService 출력 대상 프린터', () => {
  const userId = '7';
  let queue: { add: jest.Mock; getJob: jest.Mock };
  let printTasks: {
    create: jest.Mock;
    save: jest.Mock;
    findOne: jest.Mock;
    update: jest.Mock;
  };
  let printerService: {
    findOneOwned: jest.Mock;
    cancel: jest.Mock;
    cancelOnPrinter: jest.Mock;
  };
  let filesService: { exists: jest.Mock };
  let service: QueueService;

  beforeEach(() => {
    queue = { add: jest.fn(), getJob: jest.fn() };
    printTasks = {
      create: jest.fn((row: Partial<PrintTask>) => row),
      save: jest.fn((row: Partial<PrintTask>) =>
        Promise.resolve({ ...row, id: 1 }),
      ),
      findOne: jest.fn(),
      update: jest.fn(),
    };
    printerService = {
      findOneOwned: jest.fn(() =>
        Promise.resolve({ printerId: '3', name: '학교 Qidi' }),
      ),
      cancel: jest.fn(),
      cancelOnPrinter: jest.fn(),
    };
    filesService = { exists: jest.fn(() => Promise.resolve(true)) };
    service = new QueueService(
      queue as unknown as Queue,
      printTasks as unknown as Repository<PrintTask>,
      printerService as unknown as PrinterService,
      filesService as unknown as FilesService,
    );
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

      await service.cancelPrintTask(userId, 1);

      expect(printerService[method]).toHaveBeenCalledTimes(1);
      expect(printTasks.update).toHaveBeenCalledWith(
        1,
        expect.objectContaining({ status: 'CANCELLED' }),
      );
    },
  );
});
