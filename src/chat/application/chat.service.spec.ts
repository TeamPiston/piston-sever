import { ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Repository } from 'typeorm';
import type { FilesService } from '../../files/application/files.service';
import type { QueueService } from '../../queue/application/queue.service';
import type { ChatMessage } from '../entities/chat-message.entity';
import type { ChatAiService } from './chat-ai.service';
import { ChatService } from './chat.service';

describe('ChatService.sendMessage', () => {
  const clauses: string[] = [];
  const queryBuilder = {
    where: () => queryBuilder,
    andWhere: (clause: string) => {
      clauses.push(clause);
      return queryBuilder;
    },
    orderBy: () => queryBuilder,
    limit: () => queryBuilder,
    getMany: () => Promise.resolve([]),
  };
  let repository: {
    create: jest.Mock;
    save: jest.Mock;
    delete: jest.Mock;
    createQueryBuilder: jest.Mock;
  };
  let ai: { generateReply: jest.Mock };
  let service: ChatService;

  beforeEach(() => {
    repository = {
      create: jest.fn((row: Partial<ChatMessage>) => row),
      save: jest.fn((row: Partial<ChatMessage>) =>
        Promise.resolve({ ...row, chatId: row.role === 'USER' ? 10 : 11 }),
      ),
      delete: jest.fn(() => Promise.resolve()),
      createQueryBuilder: jest.fn(() => queryBuilder),
    };
    ai = { generateReply: jest.fn() };
    service = new ChatService(
      repository as unknown as Repository<ChatMessage>,
      ai as unknown as ChatAiService,
      {} as FilesService,
      {} as QueueService,
      { get: (_key: string, fallback: unknown) => fallback } as ConfigService,
    );
  });

  it('답을 만들면 질문과 답을 저장한다', async () => {
    ai.generateReply.mockResolvedValue('안녕하세요');

    await expect(service.sendMessage('7', '안녕')).resolves.toEqual({
      chatId: 11,
      jobId: null,
      reply: '안녕하세요',
    });
    expect(repository.delete).not.toHaveBeenCalled();
    // 서버가 남긴 생성·출력 시작 안내는 AI 문맥에서 뺀다(#97).
    expect(clauses).toContain(
      "NOT (chat.role = 'ASSISTANT' AND chat.job_id IS NOT NULL)",
    );
  });

  it('AI가 실패하면 저장한 질문을 지우고 오류를 그대로 돌려준다', async () => {
    const failure = new ServiceUnavailableException('크레딧 부족');
    ai.generateReply.mockRejectedValue(failure);

    await expect(service.sendMessage('7', '안녕')).rejects.toBe(failure);
    expect(repository.delete).toHaveBeenCalledWith(10);
  });
});
