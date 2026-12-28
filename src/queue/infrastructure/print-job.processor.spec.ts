import { DelayedError, Job, UnrecoverableError } from 'bullmq';
import type { Repository } from 'typeorm';
import type { FilesService } from '../../files/application/files.service';
import type { OpenscadService } from '../../openscad/application/openscad.service';
import type { PrinterService } from '../../printer/application/printer.service';
import type { SlicerService } from '../../slicer/application/slicer.service';
import type { PrintTask } from '../entities/print-task.entity';
import { PrintJobData, PrintJobProcessor } from './print-job.processor';

describe('PrintJobProcessor 출력 단계', () => {
  let printTasks: { findOne: jest.Mock; update: jest.Mock };
  let printerService: {
    print: jest.Mock;
    cancel: jest.Mock;
    readiness: jest.Mock;
    getColorSlots: jest.Mock;
  };
  let slicerService: {
    slice: jest.Mock;
    sliceColor: jest.Mock;
    estimatedSeconds: jest.Mock;
  };
  let filesService: { downloadBuffer: jest.Mock };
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
      moveToDelayed: jest.fn(() => Promise.resolve()),
      updateData: jest.fn((data: PrintJobData) => {
        job.data = data;
        return Promise.resolve();
      }),
    };
    return job as unknown as Job<PrintJobData> & {
      updateData: jest.Mock;
      moveToDelayed: jest.Mock;
    };
  };

  beforeEach(() => {
    printTasks = {
      findOne: jest.fn(() => Promise.resolve({ id: 1, status: 'PRINTING' })),
      update: jest.fn(() => Promise.resolve()),
    };
    printerService = {
      print: jest.fn(() => Promise.resolve(true)),
      cancel: jest.fn(() => Promise.resolve()),
      readiness: jest.fn(() => Promise.resolve('ready')),
      getColorSlots: jest.fn(),
    };
    slicerService = {
      slice: jest.fn(),
      sliceColor: jest.fn(() => Promise.resolve('/out/1.gcode')),
      estimatedSeconds: jest.fn(() => Promise.resolve(3600)),
    };
    filesService = {
      downloadBuffer: jest.fn(() => Promise.resolve(Buffer.from('glb'))),
    };
    processor = new PrintJobProcessor(
      {} as OpenscadService,
      slicerService as unknown as SlicerService,
      printerService as unknown as PrinterService,
      filesService as unknown as FilesService,
      printTasks as unknown as Repository<PrintTask>,
    );
  });

  it('생성·슬라이싱 중에 취소된 작업은 프린터로 보내지 않는다', async () => {
    printTasks.findOne.mockResolvedValue({ id: 1, status: 'CANCELLED' });

    await processor.process(jobAt('print'));

    expect(printerService.print).not.toHaveBeenCalled();
  });

  it.each([
    ['busy', 'PRINTER_BUSY'],
    ['bed', 'BED_NOT_CLEARED'],
  ])(
    '프린터가 %s면 보내지 않고 시도 횟수 없이 기다린다',
    async (readiness, reason) => {
      printerService.readiness.mockResolvedValue(readiness);
      const job = jobAt('print');

      await expect(processor.process(job, 'token')).rejects.toBeInstanceOf(
        DelayedError,
      );
      expect(job.moveToDelayed).toHaveBeenCalledWith(
        expect.any(Number),
        'token',
      );
      expect(printTasks.update).toHaveBeenCalledWith(1, {
        waitingReason: reason,
      });
      expect(printerService.print).not.toHaveBeenCalled();
    },
  );

  it('프린터에 닿지 않아도 실패시키지 않고 기다린다', async () => {
    printerService.readiness.mockRejectedValue(new Error('offline'));

    await expect(processor.process(jobAt('print'))).rejects.toBeInstanceOf(
      DelayedError,
    );
    expect(printTasks.update).toHaveBeenCalledWith(1, {
      waitingReason: 'PRINTER_OFFLINE',
    });
  });

  it('올리는 중에 취소되면 시작하지 않는다', async () => {
    printerService.print.mockImplementation(
      async (_path: string, shouldStart: () => Promise<boolean>) => {
        printTasks.findOne.mockResolvedValue({ id: 1, status: 'CANCELLED' });
        return shouldStart();
      },
    );

    await processor.process(jobAt('print'));

    expect(printerService.cancel).not.toHaveBeenCalled();
  });

  it('시작 직후 취소가 확인되면 방금 시작한 이 출력을 멈춘다', async () => {
    printerService.print.mockImplementation(() => {
      printTasks.findOne.mockResolvedValue({ id: 1, status: 'CANCELLED' });
      return Promise.resolve(true);
    });

    await processor.process(jobAt('print'));

    expect(printerService.cancel).toHaveBeenCalledTimes(1);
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

  it('프린터로 보낸 것만으로는 완료 처리하지 않는다(실제 완료는 프린터 상태로 갱신)', async () => {
    await processor.onCompleted(jobAt('done'));

    expect(printTasks.update).not.toHaveBeenCalled();
  });

  const colorJob = () => {
    const job = jobAt('slice');
    job.data = {
      ...job.data,
      gcodePath: undefined,
      colorSourceKey: 'meshy/7/abc.glb',
    };
    return job;
  };

  it('컬러 출력은 컬러용 Box 칸으로 GLB를 자른다', async () => {
    const slots = [
      { slot: 0, inserted: true, material: 'PLA', color: '#FFFFFF', tool: 0 },
      { slot: 1, inserted: true, material: 'PLA', color: '#F2A7B9', tool: 1 },
    ];
    printerService.getColorSlots.mockResolvedValue(slots);

    await processor.process(colorJob());

    expect(printerService.getColorSlots).toHaveBeenCalledWith('7', undefined);
    expect(filesService.downloadBuffer).toHaveBeenCalledWith('meshy/7/abc.glb');
    expect(slicerService.sliceColor).toHaveBeenCalledWith(
      Buffer.from('glb'),
      slots,
      '1',
      80,
      undefined,
      undefined,
    );
    expect(printTasks.update).toHaveBeenCalledWith(1, {
      estimatedSeconds: 3600,
    });
    expect(slicerService.slice).not.toHaveBeenCalled();
  });

  const singleJob = (slot?: number) => {
    const job = jobAt('slice');
    job.data = { ...job.data, gcodePath: undefined, slot };
    return job;
  };

  it('단색으로 고른 칸은 프린터가 그 칸으로 보내는 도구 번호로 자른다', async () => {
    // 프린터 연결이 T2→4번 칸(slot3), T3→3번 칸(slot2)으로 바뀌어 있을 때 4번 칸을 고르면 T2로 출력한다.
    printerService.getColorSlots.mockResolvedValue([
      { slot: 2, inserted: true, material: 'PLA', color: '#898F8B', tool: 3 },
      { slot: 3, inserted: true, material: 'PLA', color: '#060606', tool: 2 },
    ]);
    slicerService.slice.mockResolvedValue('/out/1.gcode');

    await processor.process(singleJob(3));

    expect(slicerService.slice).toHaveBeenCalledWith(
      '/nonexistent/1.stl',
      '1',
      expect.objectContaining({ tool: 2 }),
    );
  });

  it('칸을 고르지 않으면 도구를 바꾸지 않고, 고른 칸을 쓸 수 없으면 재시도 없이 실패시킨다', async () => {
    slicerService.slice.mockResolvedValue('/out/1.gcode');
    await processor.process(singleJob());
    expect(slicerService.slice).toHaveBeenLastCalledWith(
      '/nonexistent/1.stl',
      '1',
      expect.objectContaining({ tool: undefined }),
    );
    expect(printerService.getColorSlots).not.toHaveBeenCalled();

    printerService.getColorSlots.mockResolvedValue([]);
    await expect(processor.process(singleJob(1))).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
  });

  it('Box에 PLA가 2개 미만이면 재시도 없이 실패시킨다', async () => {
    printerService.getColorSlots.mockResolvedValue([
      { slot: 0, inserted: true, material: 'PLA', color: '#FFFFFF' },
    ]);

    await expect(processor.process(colorJob())).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
    expect(slicerService.sliceColor).not.toHaveBeenCalled();
  });
});
