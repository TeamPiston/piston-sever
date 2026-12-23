import type { ConfigService } from '@nestjs/config';
import type OpenAI from 'openai';
import { ChatAiService, SYSTEM_PROMPT } from './chat-ai.service';

describe('ChatAiService', () => {
  it('3D 생성을 약속하지 말고 생성 시작 방법을 안내하라는 시스템 지시를 맨 앞에 보낸다', async () => {
    const create = jest.fn(() =>
      Promise.resolve({ choices: [{ message: { content: '답변' } }] }),
    );
    const service = new ChatAiService(
      { chat: { completions: { create } } } as unknown as OpenAI,
      { get: () => undefined } as unknown as ConfigService,
    );

    await expect(service.generateReply([], '컵 3D로 구현해줘')).resolves.toBe(
      '답변',
    );

    const [{ messages }] = create.mock.calls[0] as unknown as [
      { messages: { role: string; content: string }[] },
    ];
    expect(messages[0]).toEqual({ role: 'system', content: SYSTEM_PROMPT });
    expect(SYSTEM_PROMPT).toContain('구현해 볼게요');
    expect(SYSTEM_PROMPT).toContain('손잡이가 있는 컵 만들어줘');
    expect(SYSTEM_PROMPT).toContain('사진을 첨부');
  });
});
