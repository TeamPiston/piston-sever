import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { FilesModule } from '../files/files.module';
import { SlicerService } from './application/slicer.service';
import { QidiStudioAdapter } from './infrastructure/qidi-studio.adapter';

@Module({
  imports: [ConfigModule, FilesModule],
  providers: [QidiStudioAdapter, SlicerService],
  exports: [SlicerService],
})
/**
 * QidiStudioAdapter와 SlicerService를 등록하고 SlicerService를 외부로 공개하는 모듈.
 */
export class SlicerModule {}
