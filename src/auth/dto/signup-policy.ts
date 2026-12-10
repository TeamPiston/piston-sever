import { applyDecorators } from '@nestjs/common';
import {
  IsEmail,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

/** 가입 가능한 이메일: 학교(@gsm.hs.kr) 또는 Gmail. 프론트 검증과 같은 규칙. */
export function IsSignupEmail() {
  return applyDecorators(
    IsEmail(),
    Matches(/@(?:gsm\.hs\.kr|gmail\.com)$/i, {
      message: '@gsm.hs.kr 또는 @gmail.com 이메일만 사용할 수 있습니다.',
    }),
  );
}

/** 비밀번호: 8~20자, 특수문자 1개 이상. 특수문자 집합은 프론트와 동일하다. */
export function IsSignupPassword() {
  return applyDecorators(
    IsString(),
    MinLength(8),
    MaxLength(20),
    Matches(/[{}[\]/?.,;:|)*~`!^\-_+<>@#$%&\\=('"]/, {
      message: '비밀번호에 특수문자를 1개 이상 포함해야 합니다.',
    }),
  );
}
