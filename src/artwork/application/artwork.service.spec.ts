import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { Repository } from 'typeorm';
import type { FilesService } from '../../files/application/files.service';
import type { ArtworkLike } from '../entities/artwork-like.entity';
import type { Artwork } from '../entities/artwork.entity';
import { ArtworkService } from './artwork.service';

describe('ArtworkService', () => {
  const row = (overrides: Partial<Artwork> = {}) =>
    ({
      artworkId: '5',
      userId: '7',
      meshyTaskId: 'task-1',
      title: '고양이',
      description: '',
      colored: true,
      hasThumbnail: false,
      createdAt: new Date('2026-12-22T00:00:00Z'),
      user: { loginId: 'cat_maker' },
      ...overrides,
    }) as Artwork;
  let artworks: {
    exists: jest.Mock;
    save: jest.Mock;
    create: jest.Mock;
    find: jest.Mock;
    findOne: jest.Mock;
    delete: jest.Mock;
  };
  let files: { listByPrefix: jest.Mock; publicUrl: jest.Mock };
  let likes: {
    upsert: jest.Mock;
    delete: jest.Mock;
    count: jest.Mock;
    find: jest.Mock;
    createQueryBuilder: jest.Mock;
  };
  let service: ArtworkService;

  beforeEach(() => {
    artworks = {
      exists: jest.fn(() => Promise.resolve(false)),
      create: jest.fn((value: Partial<Artwork>) => value),
      save: jest.fn((value: Partial<Artwork>) =>
        Promise.resolve({ ...value, artworkId: '5' }),
      ),
      find: jest.fn(() => Promise.resolve([row()])),
      findOne: jest.fn(() => Promise.resolve(row())),
      delete: jest.fn(),
    };
    files = {
      listByPrefix: jest.fn(() =>
        Promise.resolve([
          { key: 'meshy/7/task-1.stl' },
          { key: 'meshy/7/task-1.glb' },
        ]),
      ),
      publicUrl: jest.fn((key: string) => `https://files/${key}`),
    };
    const counts = [{ artworkId: '5', count: '3' }];
    const query = {
      select: () => query,
      addSelect: () => query,
      where: () => query,
      groupBy: () => query,
      getRawMany: () => Promise.resolve(counts),
    };
    likes = {
      upsert: jest.fn(),
      delete: jest.fn(),
      count: jest.fn(() => Promise.resolve(4)),
      find: jest.fn(() => Promise.resolve([{ artworkId: '5' }])),
      createQueryBuilder: jest.fn(() => query),
    };
    service = new ArtworkService(
      artworks as unknown as Repository<Artwork>,
      likes as unknown as Repository<ArtworkLike>,
      files as unknown as FilesService,
    );
  });

  it('본인 모델을 공개하면서 컬러·썸네일 여부를 파일로 확인한다', async () => {
    await service.publish('7', { meshyTaskId: 'task-1', title: '고양이' });

    expect(files.listByPrefix).toHaveBeenCalledWith('meshy/7/task-1.');
    expect(artworks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: '7',
        colored: true,
        hasThumbnail: false,
      }),
    );
  });

  it('모델이 없으면 404, 이미 공개했으면 409', async () => {
    files.listByPrefix.mockResolvedValueOnce([]);
    await expect(
      service.publish('7', { meshyTaskId: 'nope', title: 'x' }),
    ).rejects.toThrow(NotFoundException);

    artworks.exists.mockResolvedValueOnce(true);
    await expect(
      service.publish('7', { meshyTaskId: 'task-1', title: 'x' }),
    ).rejects.toThrow(ConflictException);
    expect(artworks.save).not.toHaveBeenCalled();
  });

  it('목록은 작성자 아이디·내 작품 여부·작성자 경로의 파일 URL을 준다', async () => {
    const [artwork] = await service.list('8');

    expect(artwork).toEqual({
      id: '5',
      title: '고양이',
      description: '',
      author: 'cat_maker',
      mine: false,
      meshyTaskId: 'task-1',
      modelUrl: 'https://files/meshy/7/task-1.stl',
      glbUrl: 'https://files/meshy/7/task-1.glb',
      colored: true,
      likeCount: 3,
      liked: true,
      createdAt: '2026-12-22T00:00:00.000Z',
    });
  });

  it('좋아요는 여러 번 눌러도 한 번만 세고, 취소하면 지운다', async () => {
    await expect(service.setLike('8', '5', true)).resolves.toEqual({
      likeCount: 4,
      liked: true,
    });
    expect(likes.upsert).toHaveBeenCalledWith({ artworkId: '5', userId: '8' }, [
      'artworkId',
      'userId',
    ]);
    await service.setLike('8', '5', false);
    expect(likes.delete).toHaveBeenCalledWith({ artworkId: '5', userId: '8' });

    artworks.findOne.mockResolvedValueOnce(null);
    await expect(service.setLike('8', '6', true)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('남의 작품은 내릴 수 없고, 없는 작품은 404', async () => {
    await expect(service.unpublish('8', '5')).rejects.toThrow(
      ForbiddenException,
    );
    await service.unpublish('7', '5');
    expect(artworks.delete).toHaveBeenCalledWith({ artworkId: '5' });

    artworks.findOne.mockResolvedValueOnce(null);
    await expect(service.findModel('6')).rejects.toThrow(NotFoundException);
  });
});
