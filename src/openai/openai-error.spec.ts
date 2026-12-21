import {
  AuthenticationError,
  InternalServerError,
  RateLimitError,
} from 'openai';
import { describeOpenAiError } from './openai-error';

const headers = new Headers();

describe('describeOpenAiError', () => {
  it('크레딧 부족은 다시 시도해도 소용없다', () => {
    const error = new RateLimitError(
      429,
      { code: 'insufficient_quota', message: 'You have no credits remaining.' },
      undefined,
      headers,
    );
    expect(describeOpenAiError(error)).toEqual({
      message: expect.stringContaining('크레딧') as string,
      retryable: false,
    });
  });

  it('키 오류는 다시 시도하지 않고, 요청 몰림·서버 오류는 다시 시도한다', () => {
    expect(
      describeOpenAiError(new AuthenticationError(401, {}, undefined, headers))
        ?.retryable,
    ).toBe(false);
    expect(
      describeOpenAiError(new RateLimitError(429, {}, undefined, headers))
        ?.retryable,
    ).toBe(true);
    expect(
      describeOpenAiError(new InternalServerError(500, {}, undefined, headers))
        ?.retryable,
    ).toBe(true);
  });

  it('OpenAI 오류가 아니면 null', () => {
    expect(describeOpenAiError(new Error('x'))).toBeNull();
  });
});
