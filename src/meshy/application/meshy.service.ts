import { InjectQueue } from '@nestjs/bullmq';
import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  RequestTimeoutException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { randomUUID } from 'crypto';
import Redis from 'ioredis';
import { Repository } from 'typeorm';
import { canonicalEmail } from '../../auth/canonical-email';
import { ChatMessage, ChatRole } from '../../chat/entities/chat-message.entity';
import { FilesService } from '../../files/application/files.service';
import { UserService } from '../../user/application/user.service';
import {
  MeshyApiClient,
  MeshyTaskResult,
} from '../infrastructure/meshy-api.client';
import {
  MESHY_GENERATION_QUEUE,
  MeshyGenerationJobData,
  MeshyGenerationResult,
} from '../infrastructure/meshy-generation.queue';
import { MeshyPromptService } from './meshy-prompt.service';

const POLL_INTERVAL_MS = 5000;
const MAX_POLL_ATTEMPTS = 120;
/** 시도 3회 × 폴링 최대 10분 + 여유. 워커가 죽어도 이 시간이 지나면 잠금이 풀린다. */
const ACTIVE_LOCK_TTL_SECONDS = 35 * 60;
const PENDING_PREFIX = 'pending:';

/** 값이 일치할 때만 잠금을 지운다(다른 생성의 잠금을 지우지 않도록). */
const RELEASE_IF_MATCHES = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end return 0`;

export type MeshyGenerationStatus = 'PENDING' | 'SUCCEEDED' | 'FAILED';

export interface MeshyGenerationTaskResponse {
  taskId: string;
  status: MeshyGenerationStatus;
  modelUrl?: string;
  failureReason?: string;
}

export interface MeshyModelResponse {
  taskId: string;
  status: 'SUCCEEDED';
  modelUrl: string;
  thumbnailUrl?: string;
  /** 색 있는 미리보기 모델. 텍스처 생성 전에 만든 모델에는 없다. */
  glbUrl?: string;
  createdAt: string;
}

function activeKey(userId: string): string {
  return `meshy-active:${userId}`;
}

/** 첫 생성부터 24시간 동안의 생성 횟수. 별칭 메일·탈퇴 후 재가입으로 피하지 못하게 정규화한 이메일로 센다. */
function dailyKey(email: string): string {
  return `meshy-daily:${canonicalEmail(email)}`;
}
/** 모든 사용자를 합친 하루 생성 횟수(유료 API 비용 상한). */
const GLOBAL_DAILY_KEY = 'meshy-daily-global';
const DAILY_WINDOW_SECONDS = 24 * 60 * 60;

/** 하루 횟수를 1 올리고 올린 값을 돌려준다. 처음 센 때부터 24시간 뒤 초기화된다. */
async function countDaily(redis: Redis, key: string): Promise<number> {
  const used = await redis.incr(key);
  if (used === 1) await redis.expire(key, DAILY_WINDOW_SECONDS);
  return used;
}

/**
 * Meshy 3D 생성을 비동기로 처리한다. 요청 안에서는 Meshy 작업 생성(과금 시점)만 하고,
 * 폴링과 STL 업로드는 BullMQ 작업에서 처리한다. 사용자당 진행 중인 생성은 1개로 제한해
 * 중복 요청으로 유료 작업이 여러 번 만들어지지 않게 한다.
 */
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 3D 생성 시작·완료·최종 실패 때 채팅 기록에 남기는 답변. */
export const MESHY_REPLIES = {
  started: '3D 모델을 만들기 시작했어요. 보통 몇 분 정도 걸려요.',
  completed: '3D 모델이 완성됐어요. 미리보기에서 확인해 보세요.',
  failed: '3D 모델을 만들지 못했어요. 잠시 뒤 다시 시도해 주세요.',
} as const;

@Injectable()
export class MeshyService {
  private readonly logger = new Logger(MeshyService.name);

  constructor(
    @InjectRepository(ChatMessage)
    private readonly chatMessages: Repository<ChatMessage>,
    private readonly meshyApiClient: MeshyApiClient,
    private readonly filesService: FilesService,
    private readonly configService: ConfigService,
    @InjectQueue(MESHY_GENERATION_QUEUE)
    private readonly queue: Queue<
      MeshyGenerationJobData,
      MeshyGenerationResult
    >,
    private readonly meshyPrompt: MeshyPromptService,
    private readonly userService: UserService,
  ) {}

  async startFromText(
    userId: string,
    prompt: string,
  ): Promise<{ taskId: string }> {
    // 잠금·하루 상한을 통과한 뒤에만 변환해, 생성 1건당 변환도 1번이다. 채팅에는 원문을 남긴다.
    const started = await this.start(userId, 'text', async () =>
      this.meshyApiClient.createTextTo3DTask(
        await this.meshyPrompt.toEnglish(prompt),
      ),
    );
    await this.recordStart(userId, started.taskId, prompt, null);
    return started;
  }

  /** prompt는 색·질감 요청으로 Meshy texture_prompt에 넣는다(모양은 사진을 따른다). */
  async startFromImage(
    userId: string,
    image: Buffer,
    mimeType: string,
    prompt = '',
  ): Promise<{ taskId: string }> {
    const imageUrl = `data:${mimeType};base64,${image.toString('base64')}`;
    const started = await this.start(userId, 'image', () =>
      this.meshyApiClient.createImageTo3DTask(imageUrl, prompt),
    );
    // 생성이 시작된 뒤에만 올려서, 실패한 요청의 이미지가 남지 않게 한다.
    let storedUrl: string | null = null;
    try {
      storedUrl = await this.filesService.uploadBuffer(
        `chat/${userId}/${randomUUID()}.${mimeType.split('/')[1] ?? 'bin'}`,
        image,
        mimeType,
      );
    } catch (error) {
      this.logger.warn(`3D 생성 이미지 저장 실패: ${(error as Error).message}`);
    }
    await this.recordStart(userId, started.taskId, prompt, storedUrl);
    return started;
  }

  /** 사용자 요청과 시작 답변을 순서대로 남긴다. */
  private async recordStart(
    userId: string,
    taskId: string,
    message: string,
    imageUrl: string | null,
  ): Promise<void> {
    await this.recordChat(userId, taskId, 'USER', message, imageUrl);
    await this.recordChat(userId, taskId, 'ASSISTANT', MESHY_REPLIES.started);
  }

  /**
   * 3D 생성 요청·답변을 채팅 기록에 남겨 새로고침해도 보이게 한다(GET /chats/messages).
   * jobId에 Meshy 작업 id를 넣어 프론트가 화면의 요청과 저장된 기록을 맞춘다.
   * 생성은 이미 시작·과금됐으므로 기록에 실패해도 생성은 성공으로 둔다.
   */
  async recordChat(
    userId: string,
    taskId: string,
    role: ChatRole,
    message: string,
    imageUrl: string | null = null,
  ): Promise<void> {
    try {
      await this.chatMessages.save(
        this.chatMessages.create({
          userId,
          role,
          message,
          imageUrl,
          // job_id 열은 uuid 형식만 받는다. Meshy 작업 id는 uuid지만 아니면 비워 둔다.
          jobId: UUID_PATTERN.test(taskId) ? taskId : null,
        }),
      );
    } catch (error) {
      this.logger.warn(
        `3D 생성 ${role} 채팅 기록 저장 실패(${taskId}): ${(error as Error).message}`,
      );
    }
  }

  /**
   * 본인 생성 작업의 상태를 조회한다. 없거나 남의 작업이면 404.
   */
  async getTask(
    userId: string,
    taskId: string,
  ): Promise<MeshyGenerationTaskResponse> {
    const job = await this.queue.getJob(taskId);
    if (!job || job.data.userId !== userId) {
      throw new NotFoundException('생성 작업을 찾을 수 없습니다.');
    }
    const state = await job.getState();
    if (state === 'completed') {
      return {
        taskId,
        status: 'SUCCEEDED',
        modelUrl: job.returnvalue.modelUrl,
      };
    }
    if (state === 'failed') {
      return { taskId, status: 'FAILED', failureReason: job.failedReason };
    }
    return { taskId, status: 'PENDING' };
  }

  /**
   * 본인이 만든 Meshy 모델을 오래된 것부터 돌려준다. 새로고침해도 생성 페이지 버전 목록을 되살리는 데 쓴다.
   */
  async listTasks(userId: string): Promise<MeshyModelResponse[]> {
    const prefix = `meshy/${userId}/`;
    const objects = await this.filesService.listByPrefix(prefix);
    const urls = new Map(objects.map(({ key, url }) => [key, url]));
    return objects
      .filter(({ key }) => key.endsWith('.stl'))
      .sort((a, b) => a.lastModified.getTime() - b.lastModified.getTime())
      .map(({ key, url, lastModified }) => {
        const base = key.slice(0, -'.stl'.length);
        const thumbnailUrl = urls.get(`${base}.png`);
        const glbUrl = urls.get(`${base}.glb`);
        return {
          taskId: base.slice(prefix.length),
          status: 'SUCCEEDED' as const,
          modelUrl: url,
          ...(thumbnailUrl ? { thumbnailUrl } : {}),
          ...(glbUrl ? { glbUrl } : {}),
          createdAt: lastModified.toISOString(),
        };
      });
  }

  /**
   * (워커) Meshy 작업이 끝날 때까지 폴링하고 결과 STL을 MinIO에 올린다.
   */
  async completeGeneration(
    data: MeshyGenerationJobData,
  ): Promise<MeshyGenerationResult> {
    const fetchTask =
      data.kind === 'text'
        ? () => this.meshyApiClient.getTextTo3DTask(data.meshyTaskId)
        : () => this.meshyApiClient.getImageTo3DTask(data.meshyTaskId);
    const task = await this.pollTask(fetchTask);
    return this.uploadResult(data.userId, data.meshyTaskId, task);
  }

  /** (워커) 생성이 끝나거나 최종 실패하면 그 생성이 잡고 있던 잠금을 푼다. */
  async releaseActiveLock(userId: string, taskId: string): Promise<void> {
    const redis = await this.redis();
    await redis.eval(RELEASE_IF_MATCHES, 1, activeKey(userId), taskId);
  }

  private async start(
    userId: string,
    kind: MeshyGenerationJobData['kind'],
    createMeshyTask: () => Promise<string>,
  ): Promise<{ taskId: string }> {
    const redis = await this.redis();
    const key = activeKey(userId);
    const marker = `${PENDING_PREFIX}${randomUUID()}`;
    const acquired = await redis.set(
      key,
      marker,
      'EX',
      ACTIVE_LOCK_TTL_SECONDS,
      'NX',
    );
    if (!acquired) {
      const current = await redis.get(key);
      throw new ConflictException({
        statusCode: 409,
        message: '이미 진행 중인 3D 생성이 있습니다.',
        taskId: current && !current.startsWith(PENDING_PREFIX) ? current : null,
      });
    }

    // 유료 생성 남용을 막는 사용자별·전체 하루 상한. 409(진행 중)로 막힌 요청은 세지 않는다.
    const user = await this.userService.findById(userId);
    const userDailyKey = user ? dailyKey(user.email) : `meshy-daily:${userId}`;
    const rollback = async () => {
      await redis.decr(userDailyKey);
      await redis.decr(GLOBAL_DAILY_KEY);
      await redis.eval(RELEASE_IF_MATCHES, 1, key, marker);
    };
    const limit = Number(this.configService.get('MESHY_DAILY_LIMIT')) || 10;
    const globalLimit =
      Number(this.configService.get('MESHY_GLOBAL_DAILY_LIMIT')) || 100;
    const used = await countDaily(redis, userDailyKey);
    const globalUsed = await countDaily(redis, GLOBAL_DAILY_KEY);
    if (used > limit || globalUsed > globalLimit) {
      await rollback();
      throw new HttpException(
        used > limit
          ? `3D 생성은 하루 ${limit}회까지 가능합니다.`
          : '오늘은 3D 생성 요청이 많아 더 만들 수 없습니다. 내일 다시 시도해 주세요.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    let meshyTaskId: string;
    try {
      meshyTaskId = await createMeshyTask();
    } catch (error) {
      await rollback();
      throw error;
    }
    this.logger.log(`Meshy ${kind} 작업 생성: ${meshyTaskId}`);

    await redis.set(key, meshyTaskId, 'EX', ACTIVE_LOCK_TTL_SECONDS);
    // 과금은 위에서 끝났으므로, 재시도는 폴링만 다시 해서 이중 과금이 없다.
    await this.queue.add(
      'generate',
      { userId, kind, meshyTaskId },
      {
        jobId: meshyTaskId,
        attempts: 3,
        backoff: { type: 'exponential', delay: 5000 },
      },
    );
    return { taskId: meshyTaskId };
  }

  /** 큐의 Redis 연결을 재사용한다(BullMQ 내장 ioredis 타입을 프로젝트 타입으로 맞춤). */
  private async redis(): Promise<Redis> {
    return (await this.queue.client) as unknown as Redis;
  }

  private async uploadResult(
    userId: string,
    taskId: string,
    task: MeshyTaskResult,
  ): Promise<MeshyGenerationResult> {
    const stlUrl = task.modelUrls?.stl;
    if (!stlUrl) {
      throw new InternalServerErrorException(
        'Meshy 작업 결과에 STL 파일이 없습니다.',
      );
    }
    const stlBuffer = await this.meshyApiClient.downloadModel(stlUrl);
    const modelUrl = await this.filesService.uploadBuffer(
      `meshy/${userId}/${taskId}.stl`,
      stlBuffer,
      'model/stl',
    );
    this.logger.log(`Meshy STL 업로드 완료: ${modelUrl}`);
    await this.uploadExtra(
      userId,
      taskId,
      'png',
      'image/png',
      task.thumbnailUrl,
    );
    await this.uploadExtra(
      userId,
      taskId,
      'glb',
      'model/gltf-binary',
      task.modelUrls?.glb,
    );
    return { modelUrl };
  }

  /**
   * 화면용 부가 파일(썸네일 png, 색 있는 미리보기 glb)을 STL 옆에 저장한다.
   * 출력에는 STL만 쓰므로 없거나 실패해도 생성은 성공으로 둔다.
   */
  private async uploadExtra(
    userId: string,
    taskId: string,
    extension: 'png' | 'glb',
    contentType: string,
    sourceUrl: string | undefined,
  ): Promise<void> {
    if (!sourceUrl) return;
    try {
      const file = await this.meshyApiClient.downloadModel(sourceUrl);
      await this.filesService.uploadBuffer(
        `meshy/${userId}/${taskId}.${extension}`,
        file,
        contentType,
      );
    } catch (error) {
      this.logger.warn(
        `Meshy ${extension} 저장 실패(${taskId}): ${(error as Error).message}`,
      );
    }
  }

  private async pollTask(
    fetchTask: () => Promise<MeshyTaskResult>,
  ): Promise<MeshyTaskResult> {
    for (let attempt = 0; attempt < MAX_POLL_ATTEMPTS; attempt += 1) {
      const task = await fetchTask();
      if (task.status === 'SUCCEEDED') {
        return task;
      }
      if (task.status === 'FAILED' || task.status === 'EXPIRED') {
        throw new BadRequestException(
          task.taskError ?? `Meshy 작업이 실패했습니다: ${task.status}`,
        );
      }
      await this.sleep(POLL_INTERVAL_MS);
    }
    throw new RequestTimeoutException(
      'Meshy 3D 모델 생성이 10분 내에 완료되지 않았습니다.',
    );
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
