import { Matches } from 'class-validator';
import { IsSignupEmail, IsSignupPassword } from './signup-policy';

/**
 * 회원가입 요청 DTO. 입력 규칙은 프론트 가입 폼과 같다.
 */
export class RegisterDto {
  /**
   * 인증코드를 전송받은 이메일 주소(@gsm.hs.kr 또는 @gmail.com).
   */
  @IsSignupEmail()
  email: string;

  /**
   * 영문/숫자 4~12자로 구성된 로그인 아이디.
   */
  @Matches(/^[a-zA-Z0-9]{4,12}$/, {
    message: '아이디는 영문/숫자 4~12자여야 합니다.',
  })
  id: string;

  /**
   * 8~20자, 특수문자를 포함한 비밀번호.
   */
  @IsSignupPassword()
  password: string;

  /**
   * 이메일로 발송된 6자리 인증코드.
   */
  @Matches(/^\d{6}$/, { message: '인증코드는 6자리 숫자입니다.' })
  code: string;
}
