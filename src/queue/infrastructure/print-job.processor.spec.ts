import { Job, UnrecoverableError } from 'bullmq';
import type { Repository } from 'typeorm';
import type { FilesService } from '../../files/application/files.service';
import type { OpenscadService } from '../../openscad/application/openscad.service';
import type { PrinterService } from '../../printer/application/printer.service';
import type { SlicerService } from '../../slicer/application/slicer.service';
import type { PrintTask } from '../entities/print-task.entity';
import { PrintJobData, PrintJobProcessor } from './print-job.processor';

describe('PrintJobProcessor 출력 단계', () => {
  let printTasks: { findOne: jest.Mock; update: jest.Mock };
  let printerService: { print: jest.Mock };
  let processor: PrintJobProcessor;

  // 생성·슬라이싱이 끝나 출력만 남은 작업
  const jobAt = (stage: PrintJobData['stage'], attemptsMade = 1) => {
    const job = {
      data: {
        printTaskId: 1,
        userId: '7',
        prompt: 'cube',
        stage,
        stlPath: '/nonexistent/1.stl',
        gcodePath: '/nonexistent/1.gcode',
      } as PrintJobData,
      attemptsMade,
      opts: { attempts: 3 },
      updateData: jest.fn((data: PrintJobData) => {
        job.data = data;
        return Promise.resolve();
      }),
    };
    return job as unknown as Job<PrintJobData> & { updateData: jest.Mock };
  };

  beforeEach(() => {
    printTasks = {
      findOne: jest.fn(() => Promise.resolve({ id: 1, status: 'PRINTING' })),
      update: jest.fn(() => Promise.resolve()),
    };
    printerService = { print: jest.fn(() => Promise.resolve()) };
    processor = new PrintJobProcessor(
      {} as OpenscadService,
      {} as SlicerService,
      printerService as unknown as PrinterService,
      {} as FilesService,
      printTasks as unknown as Repository<PrintTask>,
    );
  });

  it('생성·슬라이싱 중에 취소된 작업은 프린터로 보내지 않는다', async () => {
    printTasks.findOne.mockResolvedValue({ id: 1, status: 'CANCELLED' });

    await processor.process(jobAt('print'));

    expect(printerService.print).not.toHaveBeenCalled();
  });

  it('이전 시도가 출력 중에 실패했으면 재출력도 완료 처리도 하지 않고 최종 실패시킨다', async () => {
    await expect(processor.process(jobAt('printing'))).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
    expect(printerService.print).not.toHaveBeenCalled();
  });

  it('재시도가 남은 실패는 FAILED로 바꾸지 않고, 최종 실패만 PRINTING인 행을 FAILED로 바꾼다', async () => {
    await processor.onFailed(jobAt('print', 1), new Error('일시 오류'));
    expect(printTasks.update).not.toHaveBeenCalled();

    await processor.onFailed(jobAt('print', 3), new Error('최종 오류'));
    expect(printTasks.update).toHaveBeenCalledWith(
      { id: 1, status: 'PRINTING' },
      expect.objectContaining({ status: 'FAILED' }),
    );
  });

  it('완료 처리는 취소된 행을 덮어쓰지 않도록 PRINTING인 행만 바꾼다', async () => {
    await processor.onCompleted(jobAt('done'));

    expect(printTasks.update).toHaveBeenCalledWith(
      { id: 1, status: 'PRINTING' },
      expect.objectContaining({ status: 'COMPLETED' }),
    );
  });
});
