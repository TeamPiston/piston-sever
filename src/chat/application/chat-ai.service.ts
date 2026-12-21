import {
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OpenAI } from 'openai';
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';
import { describeOpenAiError } from '../../openai/openai-error';
import { OPENAI_CLIENT } from '../../openai/openai.provider';
import { ChatMessage } from '../entities/chat-message.entity';

const SYSTEM_PROMPT =
  '당신은 3D 모델 디자인을 도와주는 대화형 어시스턴트입니다. ' +
  '당신은 직접 3D 출력/생성을 트리거할 수 없습니다. ' +
  '사용자가 원하는 디자인에 대해 대화로 구체화하도록 돕고, ' +
  '사용자가 디자인에 만족하면 화면의 "출력하기" 버튼을 눌러 출력을 시작하라고 안내하세요.';

/**
 * 주어진 버퍼를 OpenAI vision 입력용 base64 data URI로 변환한다.
 */
export function toBase64DataUri(buffer: Buffer, mimeType: string): string {
  return `data:${mimeType};base64,${buffer.toString('base64')}`;
}

/**
 * OpenAI를 이용해 채팅 대화 응답을 생성하는 서비스. tools/function calling은 사용하지 않는다.
 */
@Injectable()
export class ChatAiService {
  private readonly logger = new Logger(ChatAiService.name);

  constructor(
    @Inject(OPENAI_CLIENT) private readonly openai: OpenAI | null,
    private readonly configService: ConfigService,
  ) {}

  /**
   * 최근 대화 히스토리와 현재 메시지(및 선택적 이미지)를 바탕으로 자연어 응답을 생성한다.
   */
  async generateReply(
    history: ChatMessage[],
    currentMessage: string,
    currentImageDataUri?: string,
  ): Promise<string> {
    if (!this.openai) {
      throw new InternalServerErrorException(
        'OpenAI 클라이언트가 설정되지 않았습니다 (OPENAI_API_KEY 확인 필요).',
      );
    }

    const messages: ChatCompletionMessageParam[] = [
      { role: 'system', content: SYSTEM_PROMPT },
      ...history.map(
        (chat): ChatCompletionMessageParam => ({
          role: chat.role === 'USER' ? 'user' : 'assistant',
          content: chat.message,
        }),
      ),
      {
        role: 'user',
        content: currentImageDataUri
          ? [
              { type: 'text', text: currentMessage },
              // low는 이미지 크기와 상관없이 고정 85토큰이다(high는 큰 사진에서 1,000토큰 이상).
              {
                type: 'image_url',
                image_url: { url: currentImageDataUri, detail: 'low' },
              },
            ]
          : currentMessage,
      },
    ];

    let content: string | null | undefined;
    try {
      const response = await this.openai.chat.completions.create({
        // 대화 보조라 작은 모델로 충분하다. 출력 품질이 중요한 SCAD 생성은 gpt-4o를 그대로 쓴다.
        model:
          this.configService.get<string>('OPENAI_CHAT_MODEL') || 'gpt-4o-mini',
        messages,
        max_completion_tokens: 800,
      });
      content = response.choices[0]?.message.content;
    } catch (error) {
      const described = describeOpenAiError(error);
      if (!described) throw error;
      this.logger.warn(`OpenAI 채팅 실패: ${(error as Error).message}`);
      throw new ServiceUnavailableException(described.message);
    }
    if (!content) {
      throw new InternalServerErrorException(
        'OpenAI로부터 응답을 생성하지 못했습니다.',
      );
    }
    return content;
  }
}
