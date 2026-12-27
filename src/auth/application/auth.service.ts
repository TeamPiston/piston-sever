import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { createHash, randomBytes, randomInt, randomUUID } from 'crypto';
import Redis from 'ioredis';
import { QueryFailedError } from 'typeorm';
import { UserService } from '../../user/application/user.service';
import { LoginDto } from '../dto/login.dto';
import { RegisterDto } from '../dto/register.dto';
import { MailService } from '../infrastructure/mail/mail.service';
import {
  JWT_ACCESS_SECRET,
  JWT_REFRESH_SECRET,
} from '../infrastructure/jwt/jwt-secrets.provider';
import {
  loginFailureKey,
  passwordResetKey,
  passwordResetUserKey,
  pendingRefreshTokenKey,
  previousRefreshTokenKey,
  refreshTokenKey,
  verificationAttemptsKey,
  verificationCodeKey,
} from '../infrastructure/redis/redis-keys';
import { REDIS_CLIENT } from '../infrastructure/redis/redis.provider';
import type { RefreshTokenMatch } from '../strategies/refresh-token.strategy';
import { JwtPayload } from '../types/jwt-payload.interface';

const VERIFICATION_CODE_TTL_SECONDS = 5 * 60;
const PASSWORD_RESET_TTL_SECONDS = 30 * 60;
const REFRESH_TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60;
/** 교체된 리프레시 토큰을 여러 탭의 동시 재발급용으로 더 받아 주는 시간(새 리프레시 토큰은 주지 않는다). */
const REFRESH_TOKEN_GRACE_SECONDS = 60;
const LOGIN_FAILURE_WINDOW_SECONDS = 15 * 60;
const ACCESS_TOKEN_EXPIRES_IN = '15m';
const REFRESH_TOKEN_EXPIRES_IN = '7d';
const BCRYPT_SALT_ROUNDS = 10;
const NO_ACCOUNT_MESSAGE = '입력한 이메일로 가입된 계정이 없습니다.';
const LOGIN_FAILED_MESSAGE = '아이디 또는 비밀번호가 올바르지 않습니다.';

/**
 * 리프레시 토큰 교체(KEYS: current, pending, previous / ARGV: 맞은 칸, 맞은 해시, 새 해시, TTL, 유예).
 * - current로 왔고 아직 안 쓴 새 토큰이 없으면 새 토큰을 pending에 둔다. 쓰던 토큰은 계속 유효하다
 *   (새 토큰을 버리는 이전 클라이언트도 그대로 동작한다).
 * - pending(새 토큰)으로 왔으면 그 토큰을 current로 올리고, 쓰던 토큰은 previous로 옮겨 유예 뒤 무효로 한다.
 * 저장값이 검증한 그대로일 때만 바꿔, 동시에 온 재발급 중 하나만 교체한다(나머지는 액세스 토큰만 받는다).
 */
const ROTATE_REFRESH_TOKEN = `if ARGV[1] == 'current' then
  if redis.call('get', KEYS[1]) ~= ARGV[2] or redis.call('exists', KEYS[2]) == 1 then return 0 end
  redis.call('set', KEYS[2], ARGV[3], 'EX', ARGV[4])
  return 1
end
if redis.call('get', KEYS[2]) ~= ARGV[2] then return 0 end
local old = redis.call('get', KEYS[1])
if old then redis.call('set', KEYS[3], old, 'EX', ARGV[5]) end
redis.call('set', KEYS[1], ARGV[2], 'EX', ARGV[4])
redis.call('set', KEYS[2], ARGV[3], 'EX', ARGV[4])
return 1`;

/**
 * 회원가입, 로그인, 아이디/비밀번호 찾기 및 JWT 발급/재발급/폐기를 담당하는 인증 서비스.
 * Redis를 이용해 인증코드와 리프레시 토큰(해시)을 TTL과 함께 관리한다.
 */
@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly userService: UserService,
    private readonly jwtService: JwtService,
    private readonly mailService: MailService,
    private readonly configService: ConfigService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @Inject(JWT_ACCESS_SECRET) private readonly accessTokenSecret: string,
    @Inject(JWT_REFRESH_SECRET) private readonly refreshTokenSecret: string,
  ) {}

  /**
   * 이메일 가입 여부를 확인한 뒤, 6자리 인증코드를 생성해 Redis에 5분간 저장하고 메일로 발송한다.
   * 이미 가입된 이메일이면 `ConflictException`을 던진다.
   */
  async sendVerificationCode(rawEmail: string): Promise<void> {
    const email = normalizeEmail(rawEmail);
    const alreadyExists = await this.userService.existsByEmail(email);
    if (alreadyExists) {
      throw new ConflictException('이미 가입된 이메일입니다.');
    }

    const code = randomInt(100000, 1000000).toString();
    await this.redis.set(
      verificationCodeKey(email),
      code,
      'EX',
      VERIFICATION_CODE_TTL_SECONDS,
    );
    await this.redis.del(verificationAttemptsKey(email));
    await this.mailService.sendVerificationCode(email, code);
  }

  /**
   * 이메일/아이디 중복 및 인증코드 일치 여부를 확인한 뒤 신규 사용자를 생성한다.
   * 검증 실패 시 `ConflictException` 또는 `UnauthorizedException`을 던지며,
   * DB 유니크 제약 위반(동시 가입 등)도 `ConflictException`으로 변환해 던진다.
   * 가입 성공 시 사용한 인증코드는 Redis에서 삭제한다.
   */
  async register(dto: RegisterDto): Promise<void> {
    const email = normalizeEmail(dto.email);
    const [emailExists, idExists] = await Promise.all([
      this.userService.existsByEmail(email),
      this.userService.existsByLoginId(dto.id),
    ]);
    if (emailExists) {
      throw new ConflictException('이미 가입된 이메일입니다.');
    }
    if (idExists) {
      throw new ConflictException('이미 사용 중인 아이디입니다.');
    }

    const storedCode = await this.redis.get(verificationCodeKey(email));
    if (!storedCode || storedCode !== dto.code) {
      if (storedCode) await this.countWrongCode(email);
      throw new UnauthorizedException(
        '인증코드가 일치하지 않거나 만료되었습니다.',
      );
    }

    try {
      await this.userService.create({
        loginId: dto.id,
        email,
        password: await bcrypt.hash(dto.password, BCRYPT_SALT_ROUNDS),
      });
    } catch (error) {
      if (isDuplicateEntryError(error)) {
        throw new ConflictException('이미 가입된 이메일 또는 아이디입니다.');
      }
      throw error;
    }
    await this.redis.del(
      verificationCodeKey(email),
      verificationAttemptsKey(email),
    );
  }

  /**
   * 인증코드를 틀린 횟수를 센다. VERIFICATION_MAX_ATTEMPTS(기본 5)번째로 틀리면
   * 코드를 지워 더 맞혀 볼 수 없게 하고, 새 코드를 요청하라고 알린다.
   */
  private async countWrongCode(email: string): Promise<void> {
    const key = verificationAttemptsKey(email);
    const attempts = await this.redis.incr(key);
    if (attempts === 1) {
      await this.redis.expire(key, VERIFICATION_CODE_TTL_SECONDS);
    }
    const max =
      Number(this.configService.get('VERIFICATION_MAX_ATTEMPTS')) || 5;
    if (attempts < max) return;
    await this.redis.del(verificationCodeKey(email), key);
    throw new UnauthorizedException(
      `인증코드를 ${max}회 잘못 입력해 코드가 만료되었습니다. 인증코드를 다시 요청해 주세요.`,
    );
  }

  /**
   * 이메일로 가입된 계정의 아이디를 메일로 안내한다. 메일은 응답을 기다리지 않고 보낸다.
   * 계정이 없으면(탈퇴 포함) `NotFoundException`을 던진다.
   */
  async findId(rawEmail: string): Promise<void> {
    const email = normalizeEmail(rawEmail);
    const user = await this.userService.findByEmail(email);
    if (!user) throw new NotFoundException(NO_ACCOUNT_MESSAGE);

    this.sendInBackground('아이디 찾기', () =>
      this.mailService.sendIdRecovery(email, user.loginId),
    );
  }

  /**
   * 이메일로 가입된 계정이 있으면 일회용 비밀번호 재설정 토큰을 발급해 메일로 보낸다.
   * 기존 비밀번호는 바꾸지 않으며, 새 요청이 오면 이전 토큰은 무효가 된다.
   * 계정이 없으면(탈퇴 포함) `NotFoundException`을 던진다.
   */
  async findPassword(rawEmail: string): Promise<void> {
    const email = normalizeEmail(rawEmail);
    const user = await this.userService.findByEmail(email);
    if (!user) throw new NotFoundException(NO_ACCOUNT_MESSAGE);

    const token = randomBytes(24).toString('base64url');
    const tokenHash = hashToken(token);
    const previousHash = await this.redis.get(
      passwordResetUserKey(user.userId),
    );
    const tx = this.redis.multi();
    if (previousHash) tx.del(passwordResetKey(previousHash));
    tx.set(
      passwordResetKey(tokenHash),
      user.userId,
      'EX',
      PASSWORD_RESET_TTL_SECONDS,
    );
    tx.set(
      passwordResetUserKey(user.userId),
      tokenHash,
      'EX',
      PASSWORD_RESET_TTL_SECONDS,
    );
    await tx.exec();

    const resetUrl =
      this.configService.get<string>('PASSWORD_RESET_URL') || null;
    this.sendInBackground('비밀번호 재설정', () =>
      this.mailService.sendPasswordReset(email, token, resetUrl),
    );
  }

  /**
   * 재설정 토큰을 한 번만 사용해 비밀번호를 바꾸고, 해당 사용자의 모든 세션을 폐기한다.
   * 토큰이 없거나 만료·사용됐으면 `BadRequestException`을 던진다.
   */
  async resetPassword(token: string, newPassword: string): Promise<void> {
    // GETDEL로 꺼내는 동시에 지워 같은 토큰의 동시·재사용을 막는다.
    const userId = await this.redis.getdel(passwordResetKey(hashToken(token)));
    if (!userId) {
      throw new BadRequestException(
        '재설정 코드가 올바르지 않거나 만료되었습니다.',
      );
    }

    await this.userService.updatePassword(
      userId,
      await bcrypt.hash(newPassword, BCRYPT_SALT_ROUNDS),
    );
    await this.redis.del(passwordResetUserKey(userId));
    await this.revokeAllSessions(userId);
  }

  private sendInBackground(label: string, send: () => Promise<void>): void {
    send().catch((error: unknown) =>
      this.logger.error(`${label} 메일 발송 실패`, error),
    );
  }

  /**
   * 아이디/비밀번호를 검증하여 로그인을 처리하고, 새 세션 ID로 액세스/리프레시 토큰 쌍을 발급한다.
   * 아이디가 없거나 비밀번호가 일치하지 않으면 `UnauthorizedException`을 던진다.
   * 한 아이디로 15분 안에 LOGIN_MAX_FAILURES(기본 10)번 실패하면 그 창이 지날 때까지 429로 막는다.
   * 계정 존재 여부가 드러나지 않도록 없는 아이디도 같은 방식으로 센다.
   */
  async login(
    dto: LoginDto,
  ): Promise<{ accessToken: string; refreshToken: string }> {
    const failureKey = loginFailureKey(dto.id);
    const maxFailures =
      Number(this.configService.get('LOGIN_MAX_FAILURES')) || 10;
    if (Number(await this.redis.get(failureKey)) >= maxFailures) {
      throw new HttpException(
        '로그인에 여러 번 실패해 잠시 막혔습니다. 15분 뒤 다시 시도해 주세요.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const user = await this.userService.findByLoginId(dto.id);
    if (!user || !(await bcrypt.compare(dto.password, user.password))) {
      const failures = await this.redis.incr(failureKey);
      if (failures === 1) {
        await this.redis.expire(failureKey, LOGIN_FAILURE_WINDOW_SECONDS);
      }
      throw new UnauthorizedException(LOGIN_FAILED_MESSAGE);
    }
    await this.redis.del(failureKey);

    return this.issueTokens({
      sub: user.userId,
      loginId: user.loginId,
      sessionId: randomUUID(),
    });
  }

  /**
   * 새 액세스 토큰과 새 리프레시 토큰을 발급한다. 쓰던 리프레시 토큰은 새 토큰이 처음 쓰일 때 무효가 된다.
   * 새 토큰을 저장하지 않는 이전 클라이언트는 쓰던 토큰으로 계속 재발급받는다(교체 없이 이전과 같음).
   * `match`는 RefreshTokenStrategy가 검증한 결과다. null(직전 토큰의 유예 사용)이거나, 아직 안 쓴 새 토큰이
   * 이미 있거나, 동시에 온 다른 재발급이 먼저 교체했으면 액세스 토큰만 준다.
   */
  async reissue(
    payload: JwtPayload,
    match: RefreshTokenMatch,
  ): Promise<{ accessToken: string; refreshToken?: string }> {
    const accessToken = await this.signAccessToken(payload);
    if (!match) return { accessToken };

    const refreshToken = await this.signRefreshToken(payload);
    const rotated = await this.redis.eval(
      ROTATE_REFRESH_TOKEN,
      3,
      refreshTokenKey(payload.sub, payload.sessionId),
      pendingRefreshTokenKey(payload.sub, payload.sessionId),
      previousRefreshTokenKey(payload.sub, payload.sessionId),
      match.slot,
      match.hash,
      hashToken(refreshToken),
      REFRESH_TOKEN_TTL_SECONDS,
      REFRESH_TOKEN_GRACE_SECONDS,
    );
    return rotated === 1 ? { accessToken, refreshToken } : { accessToken };
  }

  /**
   * 지정한 사용자/세션에 해당하는 리프레시 토큰을 Redis에서 삭제하여 로그아웃 처리한다.
   */
  async logout(userId: string, sessionId: string): Promise<void> {
    await this.redis.del(
      refreshTokenKey(userId, sessionId),
      pendingRefreshTokenKey(userId, sessionId),
      previousRefreshTokenKey(userId, sessionId),
    );
  }

  /**
   * 해당 사용자의 모든 세션 리프레시 토큰을 Redis에서 삭제한다.
   */
  async revokeAllSessions(userId: string): Promise<void> {
    const stream = this.redis.scanStream({
      match: refreshTokenKey(userId, '*'),
      count: 100,
    });
    for await (const keys of stream as AsyncIterable<string[]>) {
      if (keys.length > 0) await this.redis.del(...keys);
    }
  }

  private async issueTokens(
    payload: JwtPayload,
  ): Promise<{ accessToken: string; refreshToken: string }> {
    const [accessToken, refreshToken] = await Promise.all([
      this.signAccessToken(payload),
      this.signRefreshToken(payload),
    ]);

    // bcrypt는 앞 72바이트만 보므로 같은 세션의 JWT끼리 구분하지 못한다. 엔트로피가 큰 토큰이라 SHA-256으로 충분하다.
    await this.redis.set(
      refreshTokenKey(payload.sub, payload.sessionId),
      hashToken(refreshToken),
      'EX',
      REFRESH_TOKEN_TTL_SECONDS,
    );

    return { accessToken, refreshToken };
  }

  /** jti를 넣어 같은 초에 다시 발급해도 이전 토큰과 다른 값이 되게 한다(교체 판별용). */
  private signRefreshToken(payload: JwtPayload): Promise<string> {
    return this.jwtService.signAsync(payload, {
      secret: this.refreshTokenSecret,
      expiresIn: REFRESH_TOKEN_EXPIRES_IN,
      jwtid: randomUUID(),
    });
  }

  private signAccessToken(payload: JwtPayload): Promise<string> {
    return this.jwtService.signAsync(payload, {
      secret: this.accessTokenSecret,
      expiresIn: ACCESS_TOKEN_EXPIRES_IN,
    });
  }
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Redis가 유출돼도 토큰을 쓸 수 없도록 원문 대신 해시를 저장한다(재설정·리프레시 토큰). */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** PostgreSQL unique 제약 위반(SQLSTATE 23505)인지 판별한다. */
export function isDuplicateEntryError(error: unknown): boolean {
  return (
    error instanceof QueryFailedError &&
    (error as unknown as { code?: string }).code === '23505'
  );
}
