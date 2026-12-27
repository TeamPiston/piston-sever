import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ArtworkModule } from '../artwork/artwork.module';
import { FilesModule } from '../files/files.module';
import { OpenscadModule } from '../openscad/openscad.module';
import { PrinterModule } from '../printer/printer.module';
import { SlicerModule } from '../slicer/slicer.module';
import { User } from '../user/entities/user.entity';
import { PrintEstimateService } from './application/print-estimate.service';
import { QueueService } from './application/queue.service';
import { PrintTask } from './entities/print-task.entity';
import {
  PRINT_PIPELINE_QUEUE,
  PrintJobProcessor,
} from './infrastructure/print-job.processor';
import { PrintTasksController } from './print-tasks.controller';
import { QueueController } from './queue.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([PrintTask, User]),
    BullModule.registerQueue({
      name: PRINT_PIPELINE_QUEUE,
      defaultJobOptions: {
        removeOnComplete: { age: 60 * 60 * 24 * 7 },
        removeOnFail: { age: 60 * 60 * 24 * 7 },
      },
    }),
    OpenscadModule,
    SlicerModule,
    PrinterModule,
    FilesModule,
    ArtworkModule,
  ],
  providers: [QueueService, PrintJobProcessor, PrintEstimateService],
  controllers: [PrintTasksController, QueueController],
  exports: [QueueService],
})
/**
 * 프린트 파이프라인 BullMQ 큐를 등록하고, OpenSCAD/Slicer/Printer 모듈과
 * 연동하여 QueueService와 PrintJobProcessor를 제공하는 모듈.
 */
export class QueueModule {}
