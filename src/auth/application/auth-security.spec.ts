import { UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import type { Request } from 'express';
import type Redis from 'ioredis';
import type { UserService } from '../../user/application/user.service';
import type { MailService } from '../infrastructure/mail/mail.service';
import { RefreshTokenStrategy } from '../strategies/refresh-token.strategy';
import { AuthService } from './auth.service';

/** 인증에 쓰는 명령(GET/SET/DEL/INCR/EXPIRE/MGET, 리프레시 토큰 교체 스크립트)만 흉내 내는 인메모리 Redis. */
function fakeRedis() {
  const store = new Map<string, string>();
  return {
    store,
    get: (key: string) => Promise.resolve(store.get(key) ?? null),
    mget: (...keys: string[]) =>
      Promise.resolve(keys.map((key) => store.get(key) ?? null)),
    set: (key: string, value: string) => {
      store.set(key, value);
      return Promise.resolve('OK');
    },
    del: (...keys: string[]) =>
      Promise.resolve(keys.filter((key) => store.delete(key)).length),
    incr: (key: string) => {
      store.set(key, String(Number(store.get(key) ?? 0) + 1));
      return Promise.resolve(Number(store.get(key)));
    },
    expire: () => Promise.resolve(1),
    eval: (
      _script: string,
      _n: number,
      key: string,
      previousKey: string,
      expected: string,
      next: string,
    ) => {
      if (store.get(key) !== expected) return Promise.resolve(0);
      store.set(key, next);
      store.set(previousKey, expected);
      return Promise.resolve(1);
    },
  };
}

describe('AuthService 보안 제한', () => {
  let redis: ReturnType<typeof fakeRedis>;
  let service: AuthService;
  let strategy: RefreshTokenStrategy;
  let passwordHash: string;

  beforeAll(async () => {
    passwordHash = await bcrypt.hash('right-pw!', 4);
  });

  beforeEach(() => {
    redis = fakeRedis();
    const users = {
      findByLoginId: (loginId: string) =>
        Promise.resolve(
          loginId === 'kim'
            ? { userId: '1', loginId: 'kim', password: passwordHash }
            : null,
        ),
      existsByEmail: () => Promise.resolve(false),
      existsByLoginId: () => Promise.resolve(false),
      create: jest.fn(() => Promise.resolve()),
    };
    service = new AuthService(
      users as unknown as UserService,
      new JwtService({}),
      {
        sendVerificationCode: () => Promise.resolve(),
      } as unknown as MailService,
      { get: () => undefined } as unknown as ConfigService,
      redis as unknown as Redis,
      'access-secret',
      'refresh-secret',
    );
    strategy = new RefreshTokenStrategy(
      'refresh-secret',
      redis as unknown as Redis,
    );
  });

  const validate = (token: string) =>
    strategy.validate(
      { headers: { authorization: `Bearer ${token}` } } as Request,
      { sub: '1', loginId: 'kim', sessionId: sessionIdOf(token) },
    );
  const sessionIdOf = (token: string) =>
    new JwtService({}).decode<{ sessionId: string }>(token).sessionId;
  const payloadOf = (token: string) => ({
    sub: '1',
    loginId: 'kim',
    sessionId: sessionIdOf(token),
  });

  describe('로그인 계정별 잠금', () => {
    it('한 아이디로 10번 실패하면 맞는 비밀번호도 429로 막는다', async () => {
      for (let i = 0; i < 10; i += 1) {
        await expect(
          service.login({ id: 'kim', password: 'wrong' }),
        ).rejects.toBeInstanceOf(UnauthorizedException);
      }
      await expect(
        service.login({ id: 'KIM', password: 'right-pw!' }),
      ).rejects.toMatchObject({ status: 429 });
    });

    it('없는 아이디도 같은 방식으로 세어 계정 존재 여부가 드러나지 않는다', async () => {
      for (let i = 0; i < 10; i += 1) {
        await service.login({ id: 'ghost', password: 'x' }).catch(() => {});
      }
      await expect(
        service.login({ id: 'ghost', password: 'x' }),
      ).rejects.toMatchObject({ status: 429 });
    });

    it('로그인에 성공하면 실패 횟수를 지운다', async () => {
      await service.login({ id: 'kim', password: 'wrong' }).catch(() => {});
      await service.login({ id: 'kim', password: 'right-pw!' });
      expect(redis.store.has('login-fail:kim')).toBe(false);
    });
  });

  describe('이메일 인증코드 시도 제한', () => {
    const register = (code: string) =>
      service.register({
        email: 'a@b.com',
        id: 'newbie',
        password: 'pw',
        code,
      });

    it('5번 틀리면 코드를 지워 맞는 코드로도 가입할 수 없다', async () => {
      redis.store.set('email-verification:a@b.com', '123456');
      for (let i = 0; i < 4; i += 1) {
        await expect(register('000000')).rejects.toThrow('일치하지 않거나');
      }
      await expect(register('000000')).rejects.toThrow('다시 요청해 주세요');
      expect(redis.store.has('email-verification:a@b.com')).toBe(false);
      await expect(register('123456')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    it('새 코드를 받으면 틀린 횟수를 처음부터 센다', async () => {
      redis.store.set('email-verification-attempts:a@b.com', '4');
      await service.sendVerificationCode('a@b.com');
      expect(redis.store.has('email-verification-attempts:a@b.com')).toBe(
        false,
      );
    });
  });

  describe('리프레시 토큰 교체', () => {
    it('재발급마다 새 리프레시 토큰을 주고 이전 토큰은 유예 시간 동안 액세스 토큰만 받는다', async () => {
      const { refreshToken: first } = await service.login({
        id: 'kim',
        password: 'right-pw!',
      });
      const user = await validate(first);
      const reissued = await service.reissue(
        payloadOf(first),
        user.currentHash,
      );
      expect(reissued.refreshToken).toBeDefined();
      expect(reissued.refreshToken).not.toBe(first);
      await expect(validate(reissued.refreshToken!)).resolves.toMatchObject({
        currentHash: expect.any(String) as unknown,
      });

      // 다른 탭이 같은 이전 토큰으로 동시에 재발급: 교체하지 않고 액세스 토큰만 준다.
      const late = await validate(first);
      expect(late.currentHash).toBeNull();
      const lateResult = await service.reissue(payloadOf(first), null);
      expect(Object.keys(lateResult)).toEqual(['accessToken']);
    });

    it('검증 뒤 다른 요청이 먼저 교체했으면 새 리프레시 토큰을 주지 않는다', async () => {
      const { refreshToken } = await service.login({
        id: 'kim',
        password: 'right-pw!',
      });
      const user = await validate(refreshToken);
      await service.reissue(payloadOf(refreshToken), user.currentHash);

      await expect(
        service.reissue(payloadOf(refreshToken), user.currentHash),
      ).resolves.not.toHaveProperty('refreshToken');
    });

    it('유예 시간이 지난 이전 토큰이 다시 쓰이면 401이고 그 세션을 폐기한다', async () => {
      const { refreshToken: first } = await service.login({
        id: 'kim',
        password: 'right-pw!',
      });
      const { refreshToken: second } = await service.reissue(
        payloadOf(first),
        (await validate(first)).currentHash,
      );
      const sessionKey = `refresh-token:1:${sessionIdOf(first)}`;
      redis.store.delete(`${sessionKey}:previous`); // 유예 시간 만료

      await expect(validate(first)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(redis.store.has(sessionKey)).toBe(false);
      await expect(validate(second!)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    it('배포 전에 bcrypt 해시로 저장된 세션도 받아 주고 재발급 때 교체한다', async () => {
      const { refreshToken } = await service.login({
        id: 'kim',
        password: 'right-pw!',
      });
      const sessionKey = `refresh-token:1:${sessionIdOf(refreshToken)}`;
      redis.store.set(sessionKey, await bcrypt.hash(refreshToken, 4));

      const user = await validate(refreshToken);
      const { refreshToken: next } = await service.reissue(
        payloadOf(refreshToken),
        user.currentHash,
      );
      expect(next).toBeDefined();
      expect(redis.store.get(sessionKey)).not.toMatch(/^\$2/);
    });

    it('로그아웃하면 현재·이전 리프레시 토큰이 모두 무효가 된다', async () => {
      const { refreshToken: first } = await service.login({
        id: 'kim',
        password: 'right-pw!',
      });
      const { refreshToken: second } = await service.reissue(
        payloadOf(first),
        (await validate(first)).currentHash,
      );

      await service.logout('1', sessionIdOf(first));

      await expect(validate(first)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      await expect(validate(second!)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });
  });
});
