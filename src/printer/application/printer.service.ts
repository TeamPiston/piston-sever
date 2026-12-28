import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import * as fs from 'fs/promises';
import * as path from 'path';
import { Repository } from 'typeorm';
import { BoxSlot, PrinterJob, PrinterPort } from '../domain/ports/printer.port';
import { CreatePrinterDto } from '../dto/create-printer.dto';
import { UpdatePrinterDto } from '../dto/update-printer.dto';
import { Printer } from '../entities/printer.entity';
import { MoonrakerAdapter } from '../infrastructure/adapters/moonraker.adapter';
import { PrinterAdapterFactory } from '../infrastructure/printer-adapter.factory';
import { assertPublicPrinterAddress } from '../infrastructure/safe-address';

@Injectable()
export class PrinterService {
  private readonly logger = new Logger(PrinterService.name);

  constructor(
    @InjectRepository(Printer)
    private readonly printerRepository: Repository<Printer>,
    private readonly adapterFactory: PrinterAdapterFactory,
    private readonly configService: ConfigService,
  ) {}

  async register(userId: string, dto: CreatePrinterDto): Promise<Printer> {
    await assertPublicPrinterAddress(dto.type, dto.url);
    const printer = this.printerRepository.create({
      ...dto,
      userId,
      status: 'offline',
    });
    return this.printerRepository.save(printer);
  }

  async findAllByUser(userId: string): Promise<Printer[]> {
    return this.printerRepository.find({ where: { userId } });
  }

  /**
   * 저장하기 전에 입력한 설정으로 프린터에 닿는지 확인한다.
   * state는 프린터가 알려 준 상태(예: ready, printing)이고, 닿지 않으면 offline.
   */
  async testConnection(
    dto: CreatePrinterDto,
  ): Promise<{ status: 'online' | 'offline'; state: string }> {
    await assertPublicPrinterAddress(dto.type, dto.url);
    let state = 'offline';
    try {
      state = await this.adapterFactory
        .create(this.printerRepository.create(dto))
        .getStatus();
    } catch {
      // 지원하지 않는 형식 등으로 어댑터를 만들 수 없으면 연결 끊김으로 본다.
    }
    return { status: state === 'offline' ? 'offline' : 'online', state };
  }

  /** 저장된 status는 등록 때 값(offline)뿐이라 조회할 때 실제로 닿는지 확인해 채운다. */
  async withLiveStatus(printer: Printer): Promise<Printer> {
    let state = 'offline';
    try {
      state = await this.adapterFactory.create(printer).getStatus();
    } catch {
      // 설정이 잘못돼 어댑터를 만들 수 없는 프린터는 연결 끊김으로 본다.
    }
    printer.status = state === 'offline' ? 'offline' : 'online';
    return printer;
  }

  async findOneOwned(userId: string, printerId: string): Promise<Printer> {
    const printer = await this.printerRepository.findOne({
      where: { printerId },
    });
    if (!printer) {
      throw new NotFoundException('프린터를 찾을 수 없습니다.');
    }
    if (printer.userId !== userId) {
      throw new ForbiddenException('해당 프린터에 접근할 수 없습니다.');
    }
    return printer;
  }

  async update(
    userId: string,
    printerId: string,
    dto: UpdatePrinterDto,
  ): Promise<Printer> {
    const printer = await this.findOneOwned(userId, printerId);
    if (dto.url !== undefined || dto.type !== undefined) {
      await assertPublicPrinterAddress(
        dto.type ?? printer.type,
        dto.url ?? printer.url,
      );
    }
    // 생략한 필드는 DTO에 undefined로 들어오므로 제외해 기존 값을 유지한다(null은 값 삭제).
    const changes = Object.fromEntries(
      Object.entries(dto).filter(([, value]) => value !== undefined),
    );
    Object.assign(printer, changes);
    return this.printerRepository.save(printer);
  }

  async remove(userId: string, printerId: string): Promise<void> {
    const printer = await this.findOneOwned(userId, printerId);
    await this.printerRepository.remove(printer);
  }

  async getStatus(userId: string, printerId: string): Promise<string> {
    const printer = await this.findOneOwned(userId, printerId);
    const adapter = this.adapterFactory.create(printer);
    return adapter.getStatus();
  }

  /** 올린 뒤 shouldStart가 false면(그사이 취소) 시작하지 않고 false를 돌려준다. */
  async printOnPrinter(
    userId: string,
    printerId: string,
    gcodePath: string,
    shouldStart: () => Promise<boolean> = () => Promise.resolve(true),
  ): Promise<boolean> {
    const printer = await this.findOneOwned(userId, printerId);
    const adapter = this.adapterFactory.create(printer);
    const gcode = await fs.readFile(gcodePath);
    const filename = path.basename(gcodePath);
    this.logger.log(`[${printer.name}] 출력 준비: ${filename}`);
    await adapter.uploadGcode(gcode, filename);
    if (!(await shouldStart())) return false;
    await adapter.startPrint(filename);
    this.logger.log(`[${printer.name}] 출력 시작: ${filename}`);
    return true;
  }

  async cancelOnPrinter(userId: string, printerId: string): Promise<void> {
    const printer = await this.findOneOwned(userId, printerId);
    this.logger.log(`[${printer.name}] 출력 취소 요청`);
    await this.adapterFactory.create(printer).cancelPrint();
  }

  /** printerId 없이 들어온 출력은 env의 기본 프린터(MOONRAKER_URL)로 보낸다. */
  async print(
    gcodePath: string,
    shouldStart: () => Promise<boolean> = () => Promise.resolve(true),
  ): Promise<boolean> {
    const adapter = this.defaultAdapter();
    const gcode = await fs.readFile(gcodePath);
    const filename = path.basename(gcodePath);
    this.logger.log(`출력 준비: ${filename}`);
    await adapter.uploadGcode(gcode, filename);
    if (!(await shouldStart())) return false;
    await adapter.startPrint(filename);
    this.logger.log(`출력 시작: ${filename}`);
    return true;
  }

  async cancel(): Promise<void> {
    this.logger.log('출력 취소 요청');
    await this.defaultAdapter().cancelPrint();
  }

  /** printerId가 없으면 기본 프린터. 진행 상황을 알 수 없는 프린터면 null. */
  async getJob(userId: string, printerId?: string): Promise<PrinterJob | null> {
    const adapter: PrinterPort = printerId
      ? this.adapterFactory.create(await this.findOneOwned(userId, printerId))
      : this.defaultAdapter();
    return adapter.getJob ? adapter.getJob() : null;
  }

  /** 프린터 기록에서 출력 결과를 찾는다. 기록을 지원하지 않는 프린터면 undefined. */
  async getJobResult(
    userId: string,
    printerId: string | undefined,
    filename: string,
    since: Date,
  ): Promise<string | null | undefined> {
    const adapter: PrinterPort = printerId
      ? this.adapterFactory.create(await this.findOneOwned(userId, printerId))
      : this.defaultAdapter();
    return adapter.getJobResult?.(filename, since);
  }

  /**
   * 다음 출력을 보내도 되는지. 출력 중이면 busy, 끝난 출력(완료·취소·오류)이 남아 있으면
   * 판에 출력물이 있을 수 있어 bed(치웠다는 확인이 필요).
   * shortcut: 진행 상황을 알 수 없는 프린터(OctoPrint 등)는 확인하지 못해 ready로 본다.
   */
  async readiness(
    userId: string,
    printerId?: string,
  ): Promise<'ready' | 'busy' | 'bed'> {
    const job = await this.getJob(userId, printerId);
    if (!job || job.state === 'standby') return 'ready';
    return ['printing', 'paused'].includes(job.state) ? 'busy' : 'bed';
  }

  /** 판을 치웠다는 확인. 끝난 출력 기록을 지워 다음 출력이 시작될 수 있게 한다. */
  async resetFinishedJob(userId: string, printerId?: string): Promise<void> {
    const adapter: PrinterPort = printerId
      ? this.adapterFactory.create(await this.findOneOwned(userId, printerId))
      : this.defaultAdapter();
    await adapter.resetFinishedJob?.();
  }

  /** printerId가 없으면 기본 프린터의 QIDI Box 칸. Box가 없거나 지원하지 않으면 빈 배열. */
  async getBoxSlots(userId: string, printerId?: string): Promise<BoxSlot[]> {
    const adapter: PrinterPort = printerId
      ? this.adapterFactory.create(await this.findOneOwned(userId, printerId))
      : this.defaultAdapter();
    return (await adapter.getBoxSlots?.()) ?? [];
  }

  /** 출력을 보낼 프린터(printerId 없으면 기본 프린터)에 지금 닿는지. */
  async isReachable(userId: string, printerId?: string): Promise<boolean> {
    const adapter: PrinterPort = printerId
      ? this.adapterFactory.create(await this.findOneOwned(userId, printerId))
      : this.defaultAdapter();
    return (await adapter.getStatus()) !== 'offline';
  }

  /** 컬러 출력에 쓸 칸: 필라멘트가 꽂힌 PLA이고 출력할 도구가 연결된 칸만(PETG 등과 섞지 않는다). */
  async getColorSlots(
    userId: string,
    printerId?: string,
  ): Promise<(BoxSlot & { tool: number })[]> {
    return (await this.getBoxSlots(userId, printerId)).filter(
      (slot): slot is BoxSlot & { tool: number } =>
        slot.inserted && slot.material === 'PLA' && slot.tool !== undefined,
    );
  }

  /** 기본 프린터 웹캠 사진 한 장. 프론트가 1~2초마다 다시 불러 실시간처럼 보여 준다. */
  async webcamSnapshot(): Promise<Buffer> {
    const url = this.configService.get<string>('WEBCAM_SNAPSHOT_URL', '');
    if (!url) {
      throw new ServiceUnavailableException('웹캠이 설정되지 않았습니다.');
    }
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(5_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (error) {
      this.logger.warn(`웹캠 스냅샷 실패: ${(error as Error).message}`);
      throw new ServiceUnavailableException('웹캠에 연결할 수 없습니다.');
    }
  }

  private defaultAdapter(): MoonrakerAdapter {
    const moonrakerUrl = this.configService.get<string>('MOONRAKER_URL', '');
    if (!moonrakerUrl) {
      throw new Error('MOONRAKER_URL이 설정되지 않았습니다.');
    }
    return new MoonrakerAdapter(
      moonrakerUrl,
      this.configService.get<string>('MOONRAKER_API_KEY'),
    );
  }
}
