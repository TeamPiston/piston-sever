import { ConfigService } from '@nestjs/config';
import { OpenAI } from 'openai';
import {
  MESHY_PROMPT_MAX,
  MeshyPromptService,
  PROMPT_SYSTEM,
} from './meshy-prompt.service';

function serviceWith(create: jest.Mock | null) {
  const openai = create ? { chat: { completions: { create } } } : null;
  return new MeshyPromptService(
    openai as unknown as OpenAI,
    { get: () => undefined } as unknown as ConfigService,
  );
}

const reply = (content: string | null) =>
  Promise.resolve({ choices: [{ message: { content } }] });

describe('MeshyPromptService', () => {
  it('요청 문장 하나만 짧은 시스템 프롬프트와 함께 보내고 결과를 다듬어 쓴다', async () => {
    const create = jest.fn(() => reply('  a black cat figurine, sitting \n'));

    await expect(
      serviceWith(create).toEnglish('고양이 검은색 뽑아'),
    ).resolves.toBe('a black cat figurine, sitting');
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'gpt-4o-mini',
        max_completion_tokens: 100,
        messages: [
          { role: 'system', content: PROMPT_SYSTEM },
          { role: 'user', content: '고양이 검은색 뽑아' },
        ],
      }),
      { timeout: 15_000, maxRetries: 0 },
    );
  });

  it('실패하거나 결과가 비거나 키가 없으면 원문을 쓴다', async () => {
    await expect(
      serviceWith(jest.fn(() => Promise.reject(new Error('429')))).toEnglish(
        '컵',
      ),
    ).resolves.toBe('컵');
    await expect(
      serviceWith(jest.fn(() => reply(' '))).toEnglish('컵'),
    ).resolves.toBe('컵');
    await expect(serviceWith(null).toEnglish('컵')).resolves.toBe('컵');
  });

  it('Meshy 글 길이 제한을 넘지 않는다', async () => {
    const result = await serviceWith(
      jest.fn(() => reply('a'.repeat(900))),
    ).toEnglish('컵');
    expect(result).toHaveLength(MESHY_PROMPT_MAX);
  });
});
