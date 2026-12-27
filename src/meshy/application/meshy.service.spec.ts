import { ConflictException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import { Repository } from 'typeorm';
import { ChatMessage } from '../../chat/entities/chat-message.entity';
import { FilesService } from '../../files/application/files.service';
import { UserService } from '../../user/application/user.service';
import {
  MeshyApiClient,
  MeshyTaskResult,
} from '../infrastructure/meshy-api.client';
import {
  MeshyGenerationJobData,
  MeshyGenerationResult,
} from '../infrastructure/meshy-generation.queue';
import { MeshyPromptService } from './meshy-prompt.service';
import { MESHY_REPLIES, MeshyService } from './meshy.service';

/** SET NX/EX, GET, INCR/DECR/EXPIRE, 비교 후 삭제(eval)만 흉내 내는 인메모리 Redis. */
function fakeRedis() {
  const store = new Map<string, string>();
  return {
    store,
    set: jest.fn((key: string, value: string, ...args: string[]) => {
      if (args.includes('NX') && store.has(key)) return Promise.resolve(null);
      store.set(key, value);
      return Promise.resolve('OK');
    }),
    get: jest.fn((key: string) => Promise.resolve(store.get(key) ?? null)),
    incr: jest.fn((key: string) => {
      const next = Number(store.get(key) ?? 0) + 1;
      store.set(key, String(next));
      return Promise.resolve(next);
    }),
    decr: jest.fn((key: string) => {
      const next = Number(store.get(key) ?? 0) - 1;
      store.set(key, String(next));
      return Promise.resolve(next);
    }),
    expire: jest.fn(() => Promise.resolve(1)),
    eval: jest.fn((_script: string, _n: number, key: string, value: string) => {
      if (store.get(key) !== value) return Promise.resolve(0);
      store.delete(key);
      return Promise.resolve(1);
    }),
  };
}

describe('MeshyService', () => {
  let redis: ReturnType<typeof fakeRedis>;
  let queue: { client: Promise<unknown>; add: jest.Mock; getJob: jest.Mock };
  let meshy: {
    createTextTo3DTask: jest.Mock;
    createImageTo3DTask: jest.Mock;
    getTextTo3DTask: jest.Mock;
    downloadModel: jest.Mock;
  };
  let files: { uploadBuffer: jest.Mock; listByPrefix: jest.Mock };
  let service: MeshyService;

  let chatMessages: { create: jest.Mock; save: jest.Mock };
  const limits: Record<string, string> = {
    MESHY_DAILY_LIMIT: '2',
    MESHY_GLOBAL_DAILY_LIMIT: '3',
  };
  const config = { get: (key: string) => limits[key] } as ConfigService;
  // 사용자 id 'a.b+1'은 이메일 a.b+1@gmail.com으로 둔다(같은 사람의 별칭).
  const users = {
    findById: (userId: string) =>
      Promise.resolve({ email: `${userId}@gmail.com` }),
  } as unknown as UserService;

  beforeEach(() => {
    redis = fakeRedis();
    queue = {
      client: Promise.resolve(redis),
      add: jest.fn(() => Promise.resolve()),
      getJob: jest.fn(),
    };
    meshy = {
      createTextTo3DTask: jest.fn(() => Promise.resolve('task-1')),
      createImageTo3DTask: jest.fn(() => Promise.resolve('task-2')),
      getTextTo3DTask: jest.fn(),
      downloadModel: jest.fn(() => Promise.resolve(Buffer.from('stl'))),
    };
    files = {
      uploadBuffer: jest.fn(() => Promise.resolve('http://minio/model.stl')),
      listByPrefix: jest.fn(() => Promise.resolve([])),
    };
    chatMessages = {
      create: jest.fn((row: unknown) => row),
      save: jest.fn(() => Promise.resolve()),
    };
    service = new MeshyService(
      chatMessages as unknown as Repository<ChatMessage>,
      meshy as unknown as MeshyApiClient,
      files as unknown as FilesService,
      config,
      queue as unknown as Queue<MeshyGenerationJobData, MeshyGenerationResult>,
      {
        toEnglish: (text: string) => Promise.resolve(text),
      } as unknown as MeshyPromptService,
      users,
    );
  });

  it('3D 생성 요청을 채팅 기록에 남기고, uuid인 Meshy 작업 id를 jobId로 넣는다', async () => {
    const taskId = '01a29d58-dd5a-77b1-b8f5-e1163faf2be0';
    meshy.createTextTo3DTask.mockResolvedValueOnce(taskId);

    await service.startFromText('7', '연필꽂이');

    expect(chatMessages.save).toHaveBeenCalledWith({
      userId: '7',
      role: 'USER',
      message: '연필꽂이',
      imageUrl: null,
      jobId: taskId,
    });
  });

  it('글 생성은 영어 설명으로 바꿔 Meshy에 보내고 채팅에는 원문을 남긴다', async () => {
    const prompt = { toEnglish: jest.fn(() => Promise.resolve('a black cat')) };
    service = new MeshyService(
      chatMessages as unknown as Repository<ChatMessage>,
      meshy as unknown as MeshyApiClient,
      files as unknown as FilesService,
      config,
      queue as unknown as Queue<MeshyGenerationJobData, MeshyGenerationResult>,
      prompt as unknown as MeshyPromptService,
      users,
    );

    await service.startFromText('7', '고양이 검은색 뽑아');

    expect(prompt.toEnglish).toHaveBeenCalledTimes(1);
    expect(meshy.createTextTo3DTask).toHaveBeenCalledWith('a black cat');
    expect(chatMessages.save).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'USER', message: '고양이 검은색 뽑아' }),
    );
  });

  it('진행 중인 생성이 있으면 변환하지 않는다', async () => {
    const prompt = {
      toEnglish: jest.fn((text: string) => Promise.resolve(text)),
    };
    service = new MeshyService(
      chatMessages as unknown as Repository<ChatMessage>,
      meshy as unknown as MeshyApiClient,
      files as unknown as FilesService,
      config,
      queue as unknown as Queue<MeshyGenerationJobData, MeshyGenerationResult>,
      prompt as unknown as MeshyPromptService,
      users,
    );
    redis.store.set('meshy-active:7', 'task-0');

    await expect(service.startFromText('7', '컵')).rejects.toThrow(
      ConflictException,
    );
    expect(prompt.toEnglish).not.toHaveBeenCalled();
  });

  it('요청 뒤에 시작 답변(ASSISTANT)을 같은 jobId로 남긴다', async () => {
    const taskId = '01a29d58-dd5a-77b1-b8f5-e1163faf2be0';
    meshy.createTextTo3DTask.mockResolvedValueOnce(taskId);

    await service.startFromText('7', '연필꽂이');

    expect(
      chatMessages.create.mock.calls.map((call: unknown[]) => call[0]),
    ).toEqual([
      expect.objectContaining({ role: 'USER', jobId: taskId }),
      {
        userId: '7',
        role: 'ASSISTANT',
        message: MESHY_REPLIES.started,
        imageUrl: null,
        jobId: taskId,
      },
    ]);
  });

  it('사진과 함께 보낸 글을 texture_prompt로 넘기고 요청 기록에 남긴다', async () => {
    await service.startFromImage(
      '7',
      Buffer.from('png'),
      'image/png',
      '빨간색',
    );

    expect(meshy.createImageTo3DTask).toHaveBeenCalledWith(
      'data:image/png;base64,cG5n',
      '빨간색',
    );
    expect(chatMessages.create).toHaveBeenCalledWith(
      expect.objectContaining({
        role: 'USER',
        message: '빨간색',
        imageUrl: 'http://minio/model.stl',
      }),
    );
  });

  it('채팅 기록 저장에 실패해도 이미 시작한 생성은 성공으로 돌려준다', async () => {
    chatMessages.save.mockRejectedValueOnce(new Error('db down'));

    await expect(service.startFromText('7', '컵')).resolves.toEqual({
      taskId: 'task-1',
    });
    // uuid가 아닌 작업 id는 job_id(uuid 열)에 넣지 않는다.
    expect(chatMessages.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ jobId: null }),
    );
  });

  it('본인 STL만 오래된 순으로 모델 목록을 돌려준다', async () => {
    files.listByPrefix.mockResolvedValue([
      {
        key: 'meshy/u1/new.stl',
        url: 'http://f/new.stl',
        lastModified: new Date(2000),
      },
      {
        key: 'meshy/u1/note.txt',
        url: 'http://f/note.txt',
        lastModified: new Date(0),
      },
      {
        key: 'meshy/u1/old.stl',
        url: 'http://f/old.stl',
        lastModified: new Date(1000),
      },
      {
        key: 'meshy/u1/old.png',
        url: 'http://f/old.png',
        lastModified: new Date(1001),
      },
      {
        key: 'meshy/u1/old.glb',
        url: 'http://f/old.glb',
        lastModified: new Date(1002),
      },
    ]);

    await expect(service.listTasks('u1')).resolves.toEqual([
      {
        taskId: 'old',
        status: 'SUCCEEDED',
        modelUrl: 'http://f/old.stl',
        thumbnailUrl: 'http://f/old.png',
        glbUrl: 'http://f/old.glb',
        createdAt: new Date(1000).toISOString(),
      },
      {
        taskId: 'new',
        status: 'SUCCEEDED',
        modelUrl: 'http://f/new.stl',
        createdAt: new Date(2000).toISOString(),
      },
    ]);
    expect(files.listByPrefix).toHaveBeenCalledWith('meshy/u1/');
  });

  it('Meshy 작업을 한 번 만들고 폴링 작업을 큐에 넣은 뒤 taskId를 돌려준다', async () => {
    await expect(service.startFromText('u1', 'cube')).resolves.toEqual({
      taskId: 'task-1',
    });
    expect(meshy.createTextTo3DTask).toHaveBeenCalledTimes(1);
    expect(queue.add).toHaveBeenCalledWith(
      'generate',
      { userId: 'u1', kind: 'text', meshyTaskId: 'task-1' },
      expect.objectContaining({ jobId: 'task-1' }),
    );
    expect(redis.store.get('meshy-active:u1')).toBe('task-1');
  });

  it('진행 중인 생성이 있으면 Meshy를 다시 호출하지 않고 409와 기존 taskId를 준다', async () => {
    await service.startFromText('u1', 'cube');
    const error = await service
      .startFromText('u1', 'another')
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({
      taskId: 'task-1',
    });
    expect(meshy.createTextTo3DTask).toHaveBeenCalledTimes(1);
    // 다른 사용자는 영향을 받지 않는다.
    await expect(service.startFromText('u2', 'cube')).resolves.toBeDefined();
  });

  it('Meshy 작업 생성이 실패하면 잠금을 풀어 다시 시도할 수 있다', async () => {
    meshy.createTextTo3DTask.mockRejectedValueOnce(new Error('no key'));
    await expect(service.startFromText('u1', 'cube')).rejects.toThrow('no key');
    expect(redis.store.has('meshy-active:u1')).toBe(false);
    expect(queue.add).not.toHaveBeenCalled();

    await expect(service.startFromText('u1', 'cube')).resolves.toEqual({
      taskId: 'task-1',
    });
  });

  it('잠금은 해당 생성의 taskId일 때만 풀린다', async () => {
    await service.startFromText('u1', 'cube');
    await service.releaseActiveLock('u1', 'other-task');
    expect(redis.store.get('meshy-active:u1')).toBe('task-1');
    await service.releaseActiveLock('u1', 'task-1');
    expect(redis.store.has('meshy-active:u1')).toBe(false);
  });

  it('작업 상태: 남의 작업은 404, 완료·실패·진행 중을 구분한다', async () => {
    const job = (state: string, extra: object = {}) => ({
      data: { userId: 'u1' },
      getState: () => Promise.resolve(state),
      ...extra,
    });

    queue.getJob.mockResolvedValueOnce(null);
    await expect(service.getTask('u1', 'x')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    queue.getJob.mockResolvedValueOnce(job('completed'));
    await expect(service.getTask('u2', 'x')).rejects.toBeInstanceOf(
      NotFoundException,
    );

    queue.getJob.mockResolvedValueOnce(
      job('completed', { returnvalue: { modelUrl: 'http://m.stl' } }),
    );
    await expect(service.getTask('u1', 'x')).resolves.toEqual({
      taskId: 'x',
      status: 'SUCCEEDED',
      modelUrl: 'http://m.stl',
    });
    queue.getJob.mockResolvedValueOnce(job('failed', { failedReason: 'bad' }));
    await expect(service.getTask('u1', 'x')).resolves.toMatchObject({
      status: 'FAILED',
      failureReason: 'bad',
    });
    queue.getJob.mockResolvedValueOnce(job('delayed'));
    await expect(service.getTask('u1', 'x')).resolves.toMatchObject({
      status: 'PENDING',
    });
  });

  it('워커는 완료될 때까지 폴링한 뒤 STL을 사용자 경로에 업로드한다', async () => {
    jest
      .spyOn(service as unknown as { sleep: () => Promise<void> }, 'sleep')
      .mockResolvedValue();
    const pending: MeshyTaskResult = { status: 'IN_PROGRESS', progress: 50 };
    const done: MeshyTaskResult = {
      status: 'SUCCEEDED',
      progress: 100,
      modelUrls: { stl: 'https://meshy/x.stl', glb: 'https://meshy/x.glb' },
      thumbnailUrl: 'https://meshy/x.png',
    };
    meshy.getTextTo3DTask
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce(done);

    await expect(
      service.completeGeneration({
        userId: 'u1',
        kind: 'text',
        meshyTaskId: 'task-1',
      }),
    ).resolves.toEqual({ modelUrl: 'http://minio/model.stl' });
    expect(meshy.getTextTo3DTask).toHaveBeenCalledTimes(2);
    expect(files.uploadBuffer).toHaveBeenCalledWith(
      'meshy/u1/task-1.stl',
      expect.any(Buffer),
      'model/stl',
    );
    expect(files.uploadBuffer).toHaveBeenCalledWith(
      'meshy/u1/task-1.png',
      expect.any(Buffer),
      'image/png',
    );
    expect(files.uploadBuffer).toHaveBeenCalledWith(
      'meshy/u1/task-1.glb',
      expect.any(Buffer),
      'model/gltf-binary',
    );
  });

  it('썸네일 저장이 실패해도 생성은 성공으로 끝난다', async () => {
    meshy.getTextTo3DTask.mockResolvedValue({
      status: 'SUCCEEDED',
      progress: 100,
      modelUrls: { stl: 'https://meshy/x.stl' },
      thumbnailUrl: 'https://meshy/x.png',
    });
    meshy.downloadModel
      .mockResolvedValueOnce(Buffer.from('stl'))
      .mockRejectedValueOnce(new Error('thumbnail 404'));

    await expect(
      service.completeGeneration({
        userId: 'u1',
        kind: 'text',
        meshyTaskId: 'task-1',
      }),
    ).resolves.toEqual({ modelUrl: 'http://minio/model.stl' });
    expect(files.uploadBuffer).toHaveBeenCalledTimes(1);
  });

  it('하루 상한(MESHY_DAILY_LIMIT)을 넘으면 429이고 Meshy 작업을 만들지 않는다', async () => {
    for (let i = 0; i < 2; i += 1) {
      await service.startFromText('u1', 'cube');
      redis.store.delete('meshy-active:u1'); // 이전 생성이 끝난 것으로 둔다
    }

    await expect(service.startFromText('u1', 'cube')).rejects.toMatchObject({
      status: 429,
    });
    expect(meshy.createTextTo3DTask).toHaveBeenCalledTimes(2);
    expect(redis.store.has('meshy-active:u1')).toBe(false);
  });

  it('Meshy 작업 생성이 실패하면 하루 횟수를 돌려준다', async () => {
    meshy.createTextTo3DTask.mockRejectedValueOnce(new Error('meshy down'));

    await expect(service.startFromText('u1', 'cube')).rejects.toThrow();
    expect(redis.store.get('meshy-daily:u1@gmail.com')).toBe('0');
    expect(redis.store.get('meshy-daily-global')).toBe('0');
  });

  it('Gmail 별칭(점·+)으로 가입한 계정도 같은 하루 횟수를 쓴다', async () => {
    for (const userId of ['ab', 'a.b+1']) {
      await service.startFromText(userId, 'cube');
    }

    await expect(service.startFromText('a.b+2', 'cube')).rejects.toMatchObject({
      status: 429,
    });
    expect(redis.store.get('meshy-daily:ab@gmail.com')).toBe('2');
  });

  it('전체 하루 상한(MESHY_GLOBAL_DAILY_LIMIT)을 넘으면 429이고 두 횟수를 돌려준다', async () => {
    for (const userId of ['u1', 'u2', 'u3']) {
      await service.startFromText(userId, 'cube');
    }

    const error = await service
      .startFromText('u4', 'cube')
      .catch((e: unknown) => e);
    expect(error).toMatchObject({
      status: 429,
      message: expect.stringContaining('내일 다시') as unknown,
    });
    expect(meshy.createTextTo3DTask).toHaveBeenCalledTimes(3);
    expect(redis.store.get('meshy-daily:u4@gmail.com')).toBe('0');
    expect(redis.store.get('meshy-daily-global')).toBe('3');
    expect(redis.store.has('meshy-active:u4')).toBe(false);
  });
});
