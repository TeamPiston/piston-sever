import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { FilesModule } from '../files/files.module';
import { ArtworkService } from './application/artwork.service';
import { ArtworkController } from './artwork.controller';
import { ArtworkLike } from './entities/artwork-like.entity';
import { Artwork } from './entities/artwork.entity';

/** Feed에 공개한 작품(Meshy 모델) 목록·상세·공개·공개 취소. */
@Module({
  imports: [TypeOrmModule.forFeature([Artwork, ArtworkLike]), FilesModule],
  controllers: [ArtworkController],
  providers: [ArtworkService],
  exports: [ArtworkService],
})
export class ArtworkModule {}
