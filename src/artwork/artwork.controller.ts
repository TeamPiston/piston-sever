import { Throttle } from '@nestjs/throttler';
import { READ_THROTTLE } from '../auth/throttle';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ArtworkService } from './application/artwork.service';
import { ArtworkIdParam } from './dto/artwork-id.param';
import { PublishArtworkDto } from './dto/publish-artwork.dto';

@Controller('api/artworks')
export class ArtworkController {
  constructor(private readonly artworkService: ArtworkService) {}

  /** Feed 목록. ?mine=true면 내가 공개한 작품만. */
  @Get()
  @Throttle(READ_THROTTLE)
  list(@CurrentUser() user: { userId: string }, @Query('mine') mine?: string) {
    return this.artworkService.list(user.userId, mine === 'true');
  }

  @Get(':id')
  @Throttle(READ_THROTTLE)
  findOne(
    @CurrentUser() user: { userId: string },
    @Param() { id }: ArtworkIdParam,
  ) {
    return this.artworkService.findOne(user.userId, id);
  }

  @Post()
  publish(
    @CurrentUser() user: { userId: string },
    @Body() dto: PublishArtworkDto,
  ) {
    return this.artworkService.publish(user.userId, dto);
  }

  @Post(':id/like')
  like(
    @CurrentUser() user: { userId: string },
    @Param() { id }: ArtworkIdParam,
  ) {
    return this.artworkService.setLike(user.userId, id, true);
  }

  @Delete(':id/like')
  unlike(
    @CurrentUser() user: { userId: string },
    @Param() { id }: ArtworkIdParam,
  ) {
    return this.artworkService.setLike(user.userId, id, false);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  unpublish(
    @CurrentUser() user: { userId: string },
    @Param() { id }: ArtworkIdParam,
  ) {
    return this.artworkService.unpublish(user.userId, id);
  }
}
