import { ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Repository } from 'typeorm';
import type { Printer } from '../entities/printer.entity';
import type { PrinterAdapterFactory } from '../infrastructure/printer-adapter.factory';
import { PrinterService } from './printer.service';

describe('PrinterService 웹캠 스냅샷', () => {
  const serviceWith = (url?: string) =>
    new PrinterService(
      {} as Repository<Printer>,
      {} as PrinterAdapterFactory,
      { get: () => url ?? '' } as unknown as ConfigService,
    );
  const fetchMock = jest.spyOn(global, 'fetch');

  afterEach(() => fetchMock.mockReset());

  it('설정된 주소의 사진을 그대로 돌려준다', async () => {
    fetchMock.mockResolvedValue(new Response(Buffer.from('jpeg')));

    const image = await serviceWith('http://cam/snap').webcamSnapshot();

    expect(image.toString()).toBe('jpeg');
    expect(fetchMock).toHaveBeenCalledWith(
      'http://cam/snap',
      expect.anything(),
    );
  });

  it('주소가 없거나 웹캠이 응답하지 않으면 503', async () => {
    await expect(serviceWith().webcamSnapshot()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );

    fetchMock.mockResolvedValue(new Response('down', { status: 502 }));
    await expect(
      serviceWith('http://cam/snap').webcamSnapshot(),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);

    fetchMock.mockRejectedValue(new Error('ECONNREFUSED'));
    await expect(
      serviceWith('http://cam/snap').webcamSnapshot(),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});

describe('PrinterService 컬러 출력 칸', () => {
  it('필라멘트가 꽂힌 PLA이고 출력할 도구가 연결된 칸만 고른다', async () => {
    const service = new PrinterService(
      {} as Repository<Printer>,
      {} as PrinterAdapterFactory,
      { get: () => 'http://printer' } as unknown as ConfigService,
    );
    jest.spyOn(service, 'getBoxSlots').mockResolvedValue([
      { slot: 0, inserted: true, material: 'PLA', color: '#FFFFFF', tool: 0 },
      { slot: 1, inserted: false, material: 'PLA', color: '#000000', tool: 1 },
      { slot: 2, inserted: true, material: 'PETG', color: '#FAFAFA', tool: 2 },
      { slot: 3, inserted: true, material: 'PLA', color: '#060606', tool: 2 },
      { slot: 4, inserted: true, material: 'PLA', color: '#FF0000' },
    ]);

    await expect(service.getColorSlots('7')).resolves.toEqual([
      { slot: 0, inserted: true, material: 'PLA', color: '#FFFFFF', tool: 0 },
      { slot: 3, inserted: true, material: 'PLA', color: '#060606', tool: 2 },
    ]);
  });
});

describe('PrinterService 실제 연결 상태', () => {
  const serviceWith = (create: () => { getStatus: () => Promise<string> }) =>
    new PrinterService(
      {} as Repository<Printer>,
      { create } as unknown as PrinterAdapterFactory,
      { get: () => '' } as unknown as ConfigService,
    );
  const printer = () => ({ status: 'offline' }) as Printer;

  it('프린터가 응답하면 online, 닿지 않거나 어댑터를 못 만들면 offline', async () => {
    const ready = serviceWith(() => ({
      getStatus: () => Promise.resolve('ready'),
    }));
    expect((await ready.withLiveStatus(printer())).status).toBe('online');

    const down = serviceWith(() => ({
      getStatus: () => Promise.resolve('offline'),
    }));
    expect((await down.withLiveStatus(printer())).status).toBe('offline');

    const broken = serviceWith(() => {
      throw new Error('지원하지 않는 프린터');
    });
    expect((await broken.withLiveStatus(printer())).status).toBe('offline');
  });
});

describe('PrinterService 연결 테스트', () => {
  const serviceWith = (create: () => { getStatus: () => Promise<string> }) =>
    new PrinterService(
      { create: (dto: unknown) => dto } as unknown as Repository<Printer>,
      { create } as unknown as PrinterAdapterFactory,
      { get: () => '' } as unknown as ConfigService,
    );
  const dto = {
    name: 'p',
    type: 'moonraker' as const,
    url: 'http://192.0.2.1',
  };

  it('저장하지 않고 입력한 설정으로 상태를 확인한다', async () => {
    await expect(
      serviceWith(() => ({
        getStatus: () => Promise.resolve('ready'),
      })).testConnection(dto),
    ).resolves.toEqual({ status: 'online', state: 'ready' });
    await expect(
      serviceWith(() => ({
        getStatus: () => Promise.resolve('offline'),
      })).testConnection(dto),
    ).resolves.toEqual({ status: 'offline', state: 'offline' });
    await expect(
      serviceWith(() => {
        throw new Error('지원하지 않는 프린터');
      }).testConnection(dto),
    ).resolves.toEqual({ status: 'offline', state: 'offline' });
  });
});
