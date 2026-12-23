import { Job } from 'bullmq';
import { MESHY_REPLIES, MeshyService } from '../application/meshy.service';
import { MeshyGenerationProcessor } from './meshy-generation.processor';
import { MeshyGenerationJobData } from './meshy-generation.queue';

describe('MeshyGenerationProcessor', () => {
  const service = {
    releaseActiveLock: jest.fn(() => Promise.resolve()),
    recordChat: jest.fn(() => Promise.resolve()),
  };
  const processor = new MeshyGenerationProcessor(
    service as unknown as MeshyService,
  );
  const job = (attemptsMade: number) =>
    ({
      id: 'task-1',
      data: { userId: '7', kind: 'text', meshyTaskId: 'task-1' },
      attemptsMade,
      opts: { attempts: 3 },
    }) as unknown as Job<MeshyGenerationJobData>;

  beforeEach(() => jest.clearAllMocks());

  it('완료되면 잠금을 풀고 완료 답변을 남긴다', async () => {
    await processor.onCompleted(job(1));

    expect(service.releaseActiveLock).toHaveBeenCalledWith('7', 'task-1');
    expect(service.recordChat).toHaveBeenCalledWith(
      '7',
      'task-1',
      'ASSISTANT',
      MESHY_REPLIES.completed,
    );
  });

  it('재시도가 남은 실패는 답변을 남기지 않고, 최종 실패 때 한 번만 남긴다', async () => {
    await processor.onFailed(job(1), new Error('timeout'));
    await processor.onFailed(job(2), new Error('timeout'));
    expect(service.recordChat).not.toHaveBeenCalled();

    await processor.onFailed(job(3), new Error('timeout'));
    expect(service.recordChat).toHaveBeenCalledTimes(1);
    expect(service.recordChat).toHaveBeenCalledWith(
      '7',
      'task-1',
      'ASSISTANT',
      MESHY_REPLIES.failed,
    );
  });
});
