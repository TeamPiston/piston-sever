import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OpenAI } from 'openai';
import { OPENAI_CLIENT } from '../../openai/openai.provider';

/** Meshy text-to-3d prompt 상한 */
export const MESHY_PROMPT_MAX = 600;

export const PROMPT_SYSTEM =
  'Rewrite the request as a short English description of one object for a text-to-3D generator. ' +
  'Keep the subject, colors, materials, pose and details. Drop commands such as make or print. ' +
  'Reply with the description only, under 40 words. ' +
  'Example: "고양이 검은색 뽑아" -> "a black cat figurine, sitting"';

/** 글 생성 요청(한국어 명령문)을 Meshy가 잘 알아듣는 짧은 영어 물체 설명으로 바꾼다. */
@Injectable()
export class MeshyPromptService {
  private readonly logger = new Logger(MeshyPromptService.name);

  constructor(
    @Inject(OPENAI_CLIENT) private readonly openai: OpenAI | null,
    private readonly configService: ConfigService,
  ) {}

  /** 변환에 실패하거나 결과가 비면 원문을 그대로 쓴다(생성 자체는 막지 않는다). */
  async toEnglish(request: string): Promise<string> {
    if (!this.openai) return request;
    try {
      const response = await this.openai.chat.completions.create(
        {
          model:
            this.configService.get<string>('OPENAI_CHAT_MODEL') ||
            'gpt-4o-mini',
          messages: [
            { role: 'system', content: PROMPT_SYSTEM },
            { role: 'user', content: request },
          ],
          max_completion_tokens: 100,
        },
        // 생성 요청 응답을 오래 묶지 않고, 실패 시 재시도로 과금하지 않는다.
        { timeout: 15_000, maxRetries: 0 },
      );
      const text = response.choices[0]?.message.content?.trim();
      return text ? text.slice(0, MESHY_PROMPT_MAX) : request;
    } catch (error) {
      this.logger.warn(`Meshy 프롬프트 변환 실패: ${(error as Error).message}`);
      return request;
    }
  }
}
