import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { PrintEstimateService } from './application/print-estimate.service';
import { QueueService } from './application/queue.service';
import { ColorPreviewQueryDto } from './dto/color-preview-query.dto';
import {
  CreatePrintTaskDto,
  PrintOptionsDto,
} from './dto/create-print-task.dto';
import { Throttle } from '@nestjs/throttler';
import { PRINTER_READ_THROTTLE, READ_THROTTLE } from '../auth/throttle';

@Controller('api/prints')
export class PrintTasksController {
  constructor(
    private readonly queueService: QueueService,
    private readonly printEstimateService: PrintEstimateService,
  ) {}

  /** 출력하기 전 예상 시간 계산을 시작한다. 결과는 GET estimate/:id로 받는다. */
  @Post('estimate')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  estimate(
    @CurrentUser() user: { userId: string },
    @Body() dto: PrintOptionsDto,
  ) {
    return this.printEstimateService.start(user.userId, {
      printerId: dto.printerId,
      meshyTaskId: dto.meshyTaskId,
      artworkId: dto.artworkId,
      colorMode: dto.colorMode,
      sizeMm: dto.sizeMm,
      support: dto.support,
      settings: dto.settings,
    });
  }

  @Get('estimate/:id')
  @Throttle(READ_THROTTLE)
  getEstimate(
    @CurrentUser() user: { userId: string },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.printEstimateService.get(user.userId, id);
  }

  @Post()
  async create(
    @CurrentUser() user: { userId: string },
    @Body() dto: CreatePrintTaskDto,
  ) {
    const { printTask } = await this.queueService.createPrintTask(
      user.userId,
      dto.artworkName,
      {
        printerId: dto.printerId,
        meshyTaskId: dto.meshyTaskId,
        artworkId: dto.artworkId,
        colorMode: dto.colorMode,
        slot: dto.slot,
        sizeMm: dto.sizeMm,
        support: dto.support,
        settings: dto.settings,
      },
    );
    return printTask;
  }

  /** 컬러 출력 미리보기. GLB를 내려받아 칠하므로 따로 더 낮게 제한한다. */
  @Get('color-preview')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  colorPreview(
    @CurrentUser() user: { userId: string },
    @Query() query: ColorPreviewQueryDto,
  ) {
    return this.queueService.colorPreview(
      user.userId,
      { meshyTaskId: query.meshyTaskId, artworkId: query.artworkId },
      query.printerId,
      query.vividColors === 'true',
    );
  }

  @Get('current')
  @Throttle(PRINTER_READ_THROTTLE)
  async getCurrent(
    @CurrentUser() user: { userId: string },
    @Res() res: Response,
  ): Promise<void> {
    // Nest는 null 반환을 빈 본문으로 보내므로, 계약(PrintTask | null)대로 JSON으로 직접 응답한다.
    res.json(await this.queueService.getCurrentPrintTask(user.userId));
  }

  @Get(':id')
  @Throttle(PRINTER_READ_THROTTLE)
  getOne(
    @CurrentUser() user: { userId: string },
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.queueService.getPrintTask(user.userId, id);
  }

  /** 끝난(완료·실패·취소) 출력을 처음과 같은 옵션으로 다시 출력한다. */
  @Post(':id/retry')
  async retry(
    @CurrentUser() user: { userId: string },
    @Param('id', ParseIntPipe) id: number,
  ) {
    const { printTask } = await this.queueService.retryPrintTask(
      user.userId,
      id,
    );
    return printTask;
  }

  /** 관리자: 기본 프린터 판을 치웠다고 확인한다(주인이 확인하지 않아 출력이 밀릴 때). */
  @Post('bed-cleared')
  @HttpCode(HttpStatus.NO_CONTENT)
  async confirmBedClearedByAdmin(@CurrentUser() user: { userId: string }) {
    await this.queueService.confirmBedCleared(user.userId);
  }

  /** 끝난 내 출력물을 판에서 치웠다고 확인한다. 그래야 다음 출력이 시작된다. */
  @Post(':id/bed-cleared')
  @HttpCode(HttpStatus.NO_CONTENT)
  async confirmBedCleared(
    @CurrentUser() user: { userId: string },
    @Param('id', ParseIntPipe) id: number,
  ) {
    await this.queueService.confirmBedCleared(user.userId, id);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async cancel(
    @CurrentUser() user: { userId: string },
    @Param('id', ParseIntPipe) id: number,
  ) {
    await this.queueService.cancelPrintTask(user.userId, id);
  }
}
