import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { FilesService } from '../../files/application/files.service';
import { PublishArtworkDto } from '../dto/publish-artwork.dto';
import { ArtworkLike } from '../entities/artwork-like.entity';
import { Artwork } from '../entities/artwork.entity';

export interface ArtworkResponse {
  id: string;
  title: string;
  description: string;
  /** 작성자 로그인 아이디 */
  author: string;
  /** 조회한 사람이 작성자인지 */
  mine: boolean;
  meshyTaskId: string;
  modelUrl: string;
  thumbnailUrl?: string;
  glbUrl?: string;
  /** 컬러 출력 가능 여부 */
  colored: boolean;
  likeCount: number;
  /** 조회한 사람이 좋아요를 눌렀는지 */
  liked: boolean;
  createdAt: string;
}

// shortcut: 페이지 없이 최근 100개만 준다, 작품이 많아지면 커서 페이지로 바꾼다.
const LIST_LIMIT = 100;

@Injectable()
export class ArtworkService {
  constructor(
    @InjectRepository(Artwork)
    private readonly artworks: Repository<Artwork>,
    @InjectRepository(ArtworkLike)
    private readonly likes: Repository<ArtworkLike>,
    private readonly filesService: FilesService,
  ) {}

  /** 본인 Meshy 모델을 Feed에 공개한다. */
  async publish(
    userId: string,
    { meshyTaskId, title, description = '' }: PublishArtworkDto,
  ): Promise<ArtworkResponse> {
    const base = `meshy/${userId}/${meshyTaskId}`;
    const keys = new Set(
      (await this.filesService.listByPrefix(`${base}.`)).map(({ key }) => key),
    );
    if (!keys.has(`${base}.stl`)) {
      throw new NotFoundException('공개할 모델을 찾을 수 없습니다.');
    }
    if (await this.artworks.exists({ where: { userId, meshyTaskId } })) {
      throw new ConflictException('이미 Feed에 공개한 모델입니다.');
    }
    const saved = await this.artworks.save(
      this.artworks.create({
        userId,
        meshyTaskId,
        title,
        description,
        colored: keys.has(`${base}.glb`),
        hasThumbnail: keys.has(`${base}.png`),
      }),
    );
    return this.findOne(userId, saved.artworkId);
  }

  /** 공개 작품 목록(최신순). mine이면 내가 공개한 것만. */
  async list(userId: string, mine = false): Promise<ArtworkResponse[]> {
    const rows = await this.artworks.find({
      where: mine ? { userId } : {},
      relations: { user: true },
      order: { createdAt: 'DESC' },
      take: LIST_LIMIT,
    });
    const likes = await this.likeStats(
      userId,
      rows.map(({ artworkId }) => artworkId),
    );
    return rows.map((row) => this.toResponse(row, userId, likes));
  }

  async findOne(userId: string, artworkId: string): Promise<ArtworkResponse> {
    const artwork = await this.find(artworkId);
    return this.toResponse(
      artwork,
      userId,
      await this.likeStats(userId, [artworkId]),
    );
  }

  /** 좋아요를 누르거나(liked=true) 취소한다. 여러 번 눌러도 한 번만 센다. */
  async setLike(
    userId: string,
    artworkId: string,
    liked: boolean,
  ): Promise<{ likeCount: number; liked: boolean }> {
    await this.find(artworkId);
    if (liked)
      await this.likes.upsert({ artworkId, userId }, ['artworkId', 'userId']);
    else await this.likes.delete({ artworkId, userId });
    return {
      likeCount: await this.likes.count({ where: { artworkId } }),
      liked,
    };
  }

  /** 작품별 좋아요 수와 조회한 사람이 누른 작품. */
  private async likeStats(userId: string, artworkIds: string[]) {
    if (artworkIds.length === 0) {
      return { counts: new Map<string, number>(), mine: new Set<string>() };
    }
    const rows = await this.likes
      .createQueryBuilder('like')
      .select('like.artworkId', 'artworkId')
      .addSelect('COUNT(*)', 'count')
      .where({ artworkId: In(artworkIds) })
      .groupBy('like.artworkId')
      .getRawMany<{ artworkId: string; count: string }>();
    const mine = await this.likes.find({
      where: { userId, artworkId: In(artworkIds) },
      select: { artworkId: true },
    });
    return {
      counts: new Map(
        rows.map((row) => [String(row.artworkId), Number(row.count)]),
      ),
      mine: new Set(mine.map(({ artworkId }) => String(artworkId))),
    };
  }

  /** 내 작품의 공개를 취소한다. 모델 파일은 지우지 않는다. */
  async unpublish(userId: string, artworkId: string): Promise<void> {
    const artwork = await this.find(artworkId);
    if (artwork.userId !== userId) {
      throw new ForbiddenException('내가 공개한 작품만 내릴 수 있습니다.');
    }
    await this.artworks.delete({ artworkId });
  }

  /** 출력할 작품의 모델 위치(작성자 id와 Meshy 작업 id). */
  async findModel(
    artworkId: string,
  ): Promise<{ ownerId: string; meshyTaskId: string }> {
    const { userId, meshyTaskId } = await this.find(artworkId);
    return { ownerId: userId, meshyTaskId };
  }

  private async find(artworkId: string): Promise<Artwork> {
    const artwork = await this.artworks.findOne({
      where: { artworkId },
      relations: { user: true },
    });
    if (!artwork) throw new NotFoundException('작품을 찾을 수 없습니다.');
    return artwork;
  }

  private toResponse(
    artwork: Artwork,
    viewerId: string,
    likes: { counts: Map<string, number>; mine: Set<string> },
  ): ArtworkResponse {
    const base = `meshy/${artwork.userId}/${artwork.meshyTaskId}`;
    const url = (ext: string) => this.filesService.publicUrl(`${base}.${ext}`);
    return {
      id: artwork.artworkId,
      title: artwork.title,
      description: artwork.description,
      author: artwork.user?.loginId ?? '',
      mine: artwork.userId === viewerId,
      meshyTaskId: artwork.meshyTaskId,
      modelUrl: url('stl'),
      ...(artwork.hasThumbnail ? { thumbnailUrl: url('png') } : {}),
      ...(artwork.colored ? { glbUrl: url('glb') } : {}),
      colored: artwork.colored,
      likeCount: likes.counts.get(artwork.artworkId) ?? 0,
      liked: likes.mine.has(artwork.artworkId),
      createdAt: artwork.createdAt.toISOString(),
    };
  }
}
