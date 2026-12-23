import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  StreamableFile,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { PRINTER_READ_THROTTLE } from '../auth/throttle';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { PrinterService } from './application/printer.service';
import type { BoxSlot } from './domain/ports/printer.port';
import { CreatePrinterDto } from './dto/create-printer.dto';
import { PrinterResponse, toPrinterResponse } from './dto/printer-response.dto';
import { UpdatePrinterDto } from './dto/update-printer.dto';

@Controller('printer')
export class PrinterController {
  constructor(private readonly printerService: PrinterService) {}

  @Post()
  async create(
    @CurrentUser() user: { userId: string },
    @Body() dto: CreatePrinterDto,
  ): Promise<PrinterResponse> {
    return toPrinterResponse(
      await this.printerService.register(user.userId, dto),
    );
  }

  /** 저장하기 전 연결 테스트. 프린터 주소로 실제 요청을 보내므로 따로 낮게 제한한다. */
  @Post('test')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  testConnection(@Body() dto: CreatePrinterDto) {
    return this.printerService.testConnection(dto);
  }

  @Get()
  @Throttle(PRINTER_READ_THROTTLE)
  async findAll(
    @CurrentUser() user: { userId: string },
  ): Promise<PrinterResponse[]> {
    const printers = await this.printerService.findAllByUser(user.userId);
    return Promise.all(
      printers.map(async (printer) =>
        toPrinterResponse(await this.printerService.withLiveStatus(printer)),
      ),
    );
  }

  // 프론트가 1~2초마다 다시 부르므로 전역 한도(분당 60)와 따로 센다.
  @Get('webcam/snapshot')
  @Throttle(PRINTER_READ_THROTTLE)
  @Header('Content-Type', 'image/jpeg')
  @Header('Cache-Control', 'no-store')
  async webcamSnapshot(): Promise<StreamableFile> {
    return new StreamableFile(await this.printerService.webcamSnapshot());
  }

  /** 컬러 출력 전에 프린터 Box에 어떤 색이 꽂혀 있는지 보여준다. printerId가 없으면 기본 프린터. */
  @Get('box')
  @Throttle(PRINTER_READ_THROTTLE)
  getBoxSlots(
    @CurrentUser() user: { userId: string },
    @Query('printerId') printerId?: string,
  ): Promise<BoxSlot[]> {
    return this.printerService.getBoxSlots(user.userId, printerId);
  }

  @Get(':id')
  @Throttle(PRINTER_READ_THROTTLE)
  async findOne(
    @CurrentUser() user: { userId: string },
    @Param('id') id: string,
  ): Promise<PrinterResponse> {
    const printer = await this.printerService.findOneOwned(user.userId, id);
    return toPrinterResponse(await this.printerService.withLiveStatus(printer));
  }

  @Patch(':id')
  async update(
    @CurrentUser() user: { userId: string },
    @Param('id') id: string,
    @Body() dto: UpdatePrinterDto,
  ): Promise<PrinterResponse> {
    return toPrinterResponse(
      await this.printerService.update(user.userId, id, dto),
    );
  }

  @Delete(':id')
  remove(@CurrentUser() user: { userId: string }, @Param('id') id: string) {
    return this.printerService.remove(user.userId, id);
  }
}
