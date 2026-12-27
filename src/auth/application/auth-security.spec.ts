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
    /** ROTATE_REFRESH_TOKEN 스크립트와 같은 동작. */
    eval: (
      _script: string,
      _n: number,
      current: string,
      pending: string,
      previous: string,
      slot: string,
      hash: string,
      next: string,
    ) => {
      if (slot === 'current') {
        if (store.get(current) !== hash || store.has(pending)) {
          return Promise.resolve(0);
        }
        store.set(pending, next);
        return Promise.resolve(1);
      }
      if (store.get(pending) !== hash) return Promise.resolve(0);
      const old = store.get(current);
      if (old) store.set(previous, old);
      store.set(current, hash);
      store.set(pending, next);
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
    const login = async () =>
      (await service.login({ id: 'kim', password: 'right-pw!' })).refreshToken;
    const reissueWith = async (token: string) =>
      service.reissue(payloadOf(token), (await validate(token)).match);
    const sessionKey = (token: string) =>
      `refresh-token:1:${sessionIdOf(token)}`;

    it('새 리프레시 토큰을 버리는 이전 클라이언트도 쓰던 토큰으로 계속 재발급받는다', async () => {
      const first = await login();

      const one = await reissueWith(first);
      expect(one.refreshToken).toBeDefined();
      expect(one.refreshToken).not.toBe(first);
      // 새 토큰을 쓰지 않았으니 쓰던 토큰은 유효하고, 새 토큰을 또 만들지 않는다.
      for (let i = 0; i < 3; i += 1) {
        await expect(reissueWith(first)).resolves.not.toHaveProperty(
          'refreshToken',
        );
      }
    });

    it('새 토큰을 쓰면 쓰던 토큰은 유예 시간 뒤 무효가 되고, 다시 쓰이면 세션을 폐기한다', async () => {
      const first = await login();
      const second = (await reissueWith(first)).refreshToken!;

      const third = (await reissueWith(second)).refreshToken;
      expect(third).toBeDefined();
      // 다른 탭이 같은 직전 토큰으로 동시에 재발급: 유예 시간 동안은 액세스 토큰만 준다.
      await expect(validate(first)).resolves.toMatchObject({ match: null });
      expect(Object.keys(await reissueWith(first))).toEqual(['accessToken']);

      redis.store.delete(`${sessionKey(first)}:previous`); // 유예 시간 만료
      await expect(validate(first)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(redis.store.has(sessionKey(first))).toBe(false);
      await expect(validate(third!)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    it('동시에 온 재발급 중 하나만 교체한다', async () => {
      const first = await login();
      const second = (await reissueWith(first)).refreshToken!;
      const match = (await validate(second)).match;

      await service.reissue(payloadOf(second), match);
      await expect(
        service.reissue(payloadOf(second), match),
      ).resolves.not.toHaveProperty('refreshToken');
    });

    it('배포 전에 bcrypt 해시로 저장된 세션도 받아 주고, 새 토큰을 쓰면 SHA-256으로 바뀐다', async () => {
      const first = await login();
      redis.store.set(sessionKey(first), await bcrypt.hash(first, 4));

      const second = (await reissueWith(first)).refreshToken!;
      expect(second).toBeDefined();
      await reissueWith(second);
      expect(redis.store.get(sessionKey(first))).not.toMatch(/^\$2/);
    });

    it('로그아웃하면 쓰던 토큰과 새 토큰이 모두 무효가 된다', async () => {
      const first = await login();
      const second = (await reissueWith(first)).refreshToken!;

      await service.logout('1', sessionIdOf(first));

      for (const token of [first, second]) {
        await expect(validate(token)).rejects.toBeInstanceOf(
          UnauthorizedException,
        );
      }
    });
  });
});
