import { IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { IsSignupPassword } from './signup-policy';

/**
 * 비밀번호 재설정 요청 DTO. 비밀번호 규칙은 회원가입과 동일하다.
 */
export class ResetPasswordDto {
  /** 메일로 받은 재설정 코드. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  token: string;

  /** 새 비밀번호 (8~20자, 특수문자 포함). */
  @IsSignupPassword()
  newPassword: string;
}
