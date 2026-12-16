import { Module } from '@nestjs/common';
import { FilesService } from './application/files.service';
import { FilesController } from './files.controller';
import { minioClientProvider } from './infrastructure/minio-client.provider';

/**
 * FilesService를 제공·내보내고, 저장소 파일 다운로드 경로(GET /files/...)를 연다.
 */
@Module({
  controllers: [FilesController],
  providers: [minioClientProvider, FilesService],
  exports: [FilesService],
})
export class FilesModule {}
