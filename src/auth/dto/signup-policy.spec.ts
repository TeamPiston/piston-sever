import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { RegisterDto } from './register.dto';

const valid = {
  email: 'student@gsm.hs.kr',
  id: 'piston12',
  password: 'abcd1234!',
  code: '123456',
};

const failedFields = (input: object) =>
  validateSync(plainToInstance(RegisterDto, { ...valid, ...input })).map(
    (error) => error.property,
  );

describe('회원가입 입력 규칙', () => {
  it('프론트 규칙을 만족하면 통과한다', () => {
    expect(failedFields({})).toEqual([]);
    expect(failedFields({ email: 'Someone+p1@Gmail.com' })).toEqual([]);
  });

  it('학교 메일이나 Gmail이 아니면 거부한다', () => {
    expect(failedFields({ email: 'a@naver.com' })).toEqual(['email']);
    expect(failedFields({ email: 'a@gmail.com.evil.io' })).toEqual(['email']);
  });

  it('아이디는 영숫자 4~12자', () => {
    expect(failedFields({ id: 'abc' })).toEqual(['id']);
    expect(failedFields({ id: 'abcdefghijklm' })).toEqual(['id']);
    expect(failedFields({ id: 'abc_12' })).toEqual(['id']);
  });

  it('비밀번호는 8~20자이고 특수문자를 포함해야 한다', () => {
    expect(failedFields({ password: 'abcd1234' })).toEqual(['password']);
    expect(failedFields({ password: 'a!1' })).toEqual(['password']);
    expect(failedFields({ password: 'abcdefghij1234567890!' })).toEqual([
      'password',
    ]);
  });

  it('인증코드는 6자리 숫자', () => {
    expect(failedFields({ code: '12345' })).toEqual(['code']);
    expect(failedFields({ code: '12345a' })).toEqual(['code']);
  });
});
