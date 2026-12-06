import { resolveCorsOrigin } from './cors-origin';

describe('resolveCorsOrigin', () => {
  it('미설정이거나 비어 있으면 전체 허용', () => {
    expect(resolveCorsOrigin(undefined)).toBe('*');
    expect(resolveCorsOrigin('')).toBe('*');
    expect(resolveCorsOrigin(' , ')).toBe('*');
  });

  it("'*'가 포함되면 배열이 아니라 문자열 '*'를 반환한다", () => {
    expect(resolveCorsOrigin('*')).toBe('*');
    expect(resolveCorsOrigin('https://a.com,*')).toBe('*');
  });

  it('쉼표로 구분된 Origin 목록을 공백 제거 후 반환한다', () => {
    expect(resolveCorsOrigin('https://a.com, https://b.com ')).toEqual([
      'https://a.com',
      'https://b.com',
    ]);
  });

  it('/.../로 감싼 항목은 정규식으로 Origin 전체를 검사한다', () => {
    const [exact, preview] = resolveCorsOrigin(
      'https://piston-web-client.vercel.app, /^https:\\/\\/piston-web-client-[a-z0-9-]+-s25045-4358s-projects\\.vercel\\.app$/',
    ) as [string, RegExp];

    expect(exact).toBe('https://piston-web-client.vercel.app');
    expect(preview).toBeInstanceOf(RegExp);
    expect(
      preview.test(
        'https://piston-web-client-d96a5330i-s25045-4358s-projects.vercel.app',
      ),
    ).toBe(true);
    expect(
      preview.test(
        'https://piston-web-client-git-develop-s25045-4358s-projects.vercel.app',
      ),
    ).toBe(true);
    expect(preview.test('https://evil-s25045-4358s-projects.vercel.app')).toBe(
      false,
    );
    expect(
      preview.test(
        'https://piston-web-client-x-s25045-4358s-projects.vercel.app.evil.com',
      ),
    ).toBe(false);
  });
});
