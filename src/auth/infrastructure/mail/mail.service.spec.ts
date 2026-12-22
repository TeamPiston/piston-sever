import type { ConfigService } from '@nestjs/config';
import { createTransport } from 'nodemailer';
import { MailService } from './mail.service';

jest.mock('nodemailer', () => ({ createTransport: jest.fn() }));

describe('MailService 비밀번호 재설정 메일', () => {
  const sendMail = jest.fn(() => Promise.resolve());
  const service = () => {
    (createTransport as jest.Mock).mockReturnValue({ sendMail });
    return new MailService({
      get: (key: string) =>
        ({ SMTP_USER: 'piston@example.com', SMTP_PORT: '587' })[key],
    } as unknown as ConfigService);
  };
  const sent = () =>
    (sendMail.mock.calls.at(-1) as unknown as [Record<string, unknown>])[0];

  it('재설정 링크를 텍스트와 HTML 본문 모두에 넣고 표시 이름을 붙인다', async () => {
    await service().sendPasswordReset(
      'user@example.com',
      'a'.repeat(32),
      'https://piston.example/reset-password',
    );

    const link = `https://piston.example/reset-password?token=${'a'.repeat(32)}`;
    expect(sent().from).toEqual({
      name: 'Piston',
      address: 'piston@example.com',
    });
    expect(sent().text).toContain(link);
    expect(sent().html).toContain(`href="${link}"`);
  });

  it('재설정 주소가 없으면 링크 없이 코드만 보낸다', async () => {
    await service().sendPasswordReset('user@example.com', 'code', null);

    expect(sent().html).not.toContain('href=');
    expect(sent().text).not.toContain('재설정 링크');
  });
});
