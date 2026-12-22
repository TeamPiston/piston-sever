import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { LoginDto } from './login.dto';

describe('LoginDto', () => {
  const errorsFor = async (body: Record<string, unknown>) =>
    (await validate(plainToInstance(LoginDto, body))).map(
      ({ property }) => property,
    );

  it('아이디 30자·비밀번호 128자까지 받고 그보다 길면 거부한다', async () => {
    expect(
      await errorsFor({ id: 'a'.repeat(30), password: 'p'.repeat(128) }),
    ).toEqual([]);
    expect(
      await errorsFor({ id: 'a'.repeat(31), password: 'p'.repeat(129) }),
    ).toEqual(['id', 'password']);
  });
});
