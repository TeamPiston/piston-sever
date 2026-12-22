import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { FilesService } from '../../files/application/files.service';
import type { PrinterService } from '../../printer/application/printer.service';
import type { SlicerService } from '../../slicer/application/slicer.service';
import { PrintEstimateService } from './print-estimate.service';
import type { QueueService } from './queue.service';

jest.mock('../../slicer/application/stl-normalize', () => ({
  normalizeStl: (buffer: Buffer) => buffer,
}));

describe('PrintEstimateService', () => {
  let slicer: { slice: jest.Mock; sliceColor: jest.Mock; summary: jest.Mock };
  let service: PrintEstimateService;
  const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

  beforeEach(() => {
    slicer = {
      slice: jest.fn(() => Promise.resolve('/nonexistent/estimate.gcode')),
      sliceColor: jest.fn(() => Promise.resolve('/nonexistent/color.gcode')),
      summary: jest.fn(() =>
        Promise.resolve({ estimatedSeconds: 13238, filamentGrams: 45.5 }),
      ),
    };
    service = new PrintEstimateService(
      {
        modelBase: (
          _userId: string,
          { meshyTaskId }: { meshyTaskId?: string },
        ) => Promise.resolve(meshyTaskId ? `meshy/7/${meshyTaskId}` : null),
      } as unknown as QueueService,
      {
        exists: () => Promise.resolve(true),
        downloadBuffer: () => Promise.resolve(Buffer.from('solid')),
      } as unknown as FilesService,
      {
        getColorSlots: () => Promise.resolve([{ slot: 0, color: '#FFFFFF' }]),
      } as unknown as PrinterService,
      slicer as unknown as SlicerService,
    );
  });

  it('바로 대기 상태를 주고, 슬라이싱이 끝나면 예상 시간과 필라멘트 양을 준다', async () => {
    const started = await service.start('7', {
      meshyTaskId: 'task-1',
      sizeMm: 140,
      settings: { layerHeight: 0.2 },
    });
    expect(started.status).toBe('pending');

    await flush();
    expect(service.get('7', started.id)).toEqual({
      id: started.id,
      status: 'done',
      estimatedSeconds: 13238,
      filamentGrams: 45.5,
    });
    expect(slicer.slice).toHaveBeenCalledWith(
      expect.any(String),
      `estimate-${started.id}`,
      { support: undefined, settings: { layerHeight: 0.2 } },
    );
  });

  it('같은 설정은 다시 자르지 않고, 남의 계산은 볼 수 없다', async () => {
    const first = await service.start('7', { meshyTaskId: 'task-1' });
    await flush();
    const again = await service.start('7', { meshyTaskId: 'task-1' });

    expect(again.id).toBe(first.id);
    expect(slicer.slice).toHaveBeenCalledTimes(1);
    expect(() => service.get('8', first.id)).toThrow(NotFoundException);
  });

  it('모델이 없으면 400, 컬러인데 Box PLA가 2개 미만이면 400', async () => {
    await expect(service.start('7', {})).rejects.toThrow(BadRequestException);
    await expect(
      service.start('7', { meshyTaskId: 'task-1', colorMode: 'multi' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('슬라이싱에 실패하면 실패 상태와 안내를 준다', async () => {
    slicer.slice.mockRejectedValueOnce(new Error('Nothing to be sliced'));
    const started = await service.start('7', { meshyTaskId: 'task-2' });
    await flush();

    expect(service.get('7', started.id)).toMatchObject({ status: 'failed' });
  });
});
