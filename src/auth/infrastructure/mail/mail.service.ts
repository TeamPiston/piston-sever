import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createTransport, Transporter } from 'nodemailer';

/**
 * SMTP를 통해 인증코드, 아이디/비밀번호 찾기 메일을 발송하는 서비스.
 */
@Injectable()
export class MailService {
  private readonly transporter: Transporter;
  private readonly from: { name: string; address: string };

  /**
   * `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` 환경변수로 nodemailer
   * 트랜스포터를 초기화한다. 포트가 465이면 SMTPS(secure)로 연결한다.
   */
  constructor(private readonly configService: ConfigService) {
    const user = this.configService.get<string>('SMTP_USER', '');
    // 표시 이름 없이 주소만 보내면 스팸 점수가 오르기 쉽다.
    this.from = { name: 'Piston', address: user };
    const port = Number(this.configService.get<string>('SMTP_PORT'));
    this.transporter = createTransport({
      host: this.configService.get<string>('SMTP_HOST'),
      port,
      secure: port === 465,
      auth: {
        user,
        pass: this.configService.get<string>('SMTP_PASS'),
      },
    });
  }

  /**
   * 이메일 인증코드를 담은 메일을 발송한다.
   */
  async sendVerificationCode(email: string, code: string): Promise<void> {
    await this.transporter.sendMail({
      from: this.from,
      to: email,
      subject: '[Piston] 이메일 인증코드',
      text: `인증코드: ${code}\n5분 이내에 입력해주세요.`,
      html: this.buildAchievementHtml({
        subtitle: 'Email Verification',
        value: code,
        footer: '5분 이내에 입력해주세요. 요청하지 않았다면 무시해도 됩니다.',
      }),
    });
  }

  /**
   * 가입 시 사용한 로그인 아이디를 안내하는 메일을 발송한다.
   */
  async sendIdRecovery(email: string, loginId: string): Promise<void> {
    await this.transporter.sendMail({
      from: this.from,
      to: email,
      subject: '[Piston] 아이디 찾기',
      text: `회원님의 아이디: ${loginId}`,
      html: this.buildAchievementHtml({
        subtitle: 'Find ID',
        value: loginId,
        footer: '본인이 요청하지 않았다면 이 이메일을 무시해주세요.',
      }),
    });
  }

  /**
   * 비밀번호 재설정 코드(와 설정돼 있으면 재설정 링크)를 안내하는 메일을 발송한다.
   */
  async sendPasswordReset(
    email: string,
    token: string,
    resetUrl: string | null,
  ): Promise<void> {
    const link = resetUrl
      ? `${resetUrl}${resetUrl.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`
      : null;
    await this.transporter.sendMail({
      from: this.from,
      to: email,
      subject: '[Piston] 비밀번호 재설정',
      text: [
        `비밀번호 재설정 코드: ${token}`,
        link ? `재설정 링크: ${link}` : null,
        '30분 이내에 한 번만 사용할 수 있습니다.',
        '본인이 요청하지 않았다면 이 메일을 무시해주세요. 기존 비밀번호는 바뀌지 않습니다.',
      ]
        .filter(Boolean)
        .join('\n'),
      // 텍스트와 HTML 본문 내용이 다르면 스팸으로 분류되기 쉬워 링크를 HTML에도 넣는다.
      html: this.buildAchievementHtml({
        subtitle: 'Reset Password',
        value: token,
        link: link ? { href: link, label: '비밀번호 재설정하기' } : undefined,
        footer:
          '30분 이내에 한 번만 사용할 수 있습니다. 본인이 요청하지 않았다면 무시해주세요. 기존 비밀번호는 바뀌지 않습니다.',
      }),
    });
  }

  /**
   * 인증코드/아이디/비밀번호 안내 메일에 공통으로 사용하는 "업적 달성" 스타일의
   * HTML 본문을 생성한다.
   */
  private buildAchievementHtml({
    subtitle,
    value,
    link,
    footer,
  }: {
    subtitle: string;
    value: string;
    link?: { href: string; label: string };
    footer: string;
  }): string {
    // 32자 재설정 코드 같은 긴 값은 글자 간격을 줄이고 줄바꿈해 칸을 넘지 않게 한다.
    const long = value.length > 12;
    const linkRow = link
      ? `
                    <tr>
                      <td style="padding:0 24px 18px;" align="center">
                        <a href="${link.href}" style="display:inline-block;padding:10px 18px;background:#6AA84F;border:3px solid #000000;font-family:'Courier New',monospace;font-size:14px;font-weight:700;color:#FFFFFF;text-decoration:none;">${link.label}</a>
                      </td>
                    </tr>`
      : '';
    return `
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#1E1E1E;padding:40px 16px;">
        <tr>
          <td align="center">
            <table role="presentation" width="420" cellpadding="0" cellspacing="0" style="border:6px solid #000000;">
              <tr>
                <td style="border:6px solid #C6C6C6;background:#313131;padding:0;">

                  <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                    <tr>
                      <td style="padding:20px 24px 16px;" align="left">
                        <table role="presentation" cellpadding="0" cellspacing="0">
                          <tr>
                            <td width="28" height="28" style="width:28px;height:28px;">
                              <div style="width:28px;height:11px;background:#6AA84F;border:2px solid #000000;border-bottom:none;"></div>
                              <div style="width:28px;height:11px;background:#8B5A2B;border:2px solid #000000;border-top:none;"></div>
                            </td>
                            <td style="padding-left:12px;" valign="middle">
                              <p style="margin:0;font-family:'Courier New',monospace;font-size:16px;font-weight:700;color:#FFD700;text-shadow:1px 1px 0 #000000;">
                                ACHIEVEMENT GET!
                              </p>
                              <p style="margin:2px 0 0;font-family:'Courier New',monospace;font-size:12px;color:#FFFFFF;">
                                Piston &middot; ${subtitle}
                              </p>
                            </td>
                          </tr>
                        </table>
                      </td>
                    </tr>
                    <tr>
                      <td style="padding:0 24px 24px;">
                        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:4px solid #000000;">
                          <tr>
                            <td style="border:4px solid #4A4A4A;background:#000000;padding:22px 12px;text-align:center;">
                              <span style="font-family:'Courier New',monospace;font-size:${long ? 18 : 32}px;font-weight:700;letter-spacing:${long ? 2 : 8}px;word-break:break-all;color:#55FFFF;text-shadow:2px 2px 0 #00575A;">
                                ${value}
                              </span>
                            </td>
                          </tr>
                        </table>
                      </td>
                    </tr>${linkRow}
                    <tr>
                      <td style="padding:0 24px 22px;">
                        <p style="margin:0;font-family:'Courier New',monospace;font-size:12px;color:#AAAAAA;">
                          &gt; ${footer}
                        </p>
                      </td>
                    </tr>
                  </table>

                </td>
              </tr>
            </table>
          </td>
        </tr>
      </table>
    `;
  }
}
