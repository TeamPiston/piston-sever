import { IsSignupEmail } from './signup-policy';

/**
 * 이메일 인증코드 발송 요청 DTO.
 */
export class SendCodeDto {
  /**
   * 인증코드를 받을 이메일 주소(@gsm.hs.kr 또는 @gmail.com).
   */
  @IsSignupEmail()
  email: string;
}
