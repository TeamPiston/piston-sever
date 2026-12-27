import { LookupAddress } from 'dns';
import {
  assertPublicPrinterAddress,
  isBlockedIp,
  safeLookup,
} from './safe-address';

describe('safe-address', () => {
  it('내부·로컬·메타데이터 주소를 막고 공인 주소는 통과시킨다', () => {
    for (const ip of [
      '127.0.0.1',
      '10.1.2.3',
      '172.17.0.1',
      '192.168.1.112',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '::1',
      'fd00::1',
      'fe80::1',
      '::ffff:127.0.0.1',
      'not-an-ip',
    ]) {
      expect(isBlockedIp(ip)).toBe(true);
    }
    expect(isBlockedIp('8.8.8.8')).toBe(false);
    expect(isBlockedIp('2001:4860:4860::8888')).toBe(false);
  });

  it('등록 주소: 내부 IP, ?·#, 계정 정보, http(s) 아닌 주소를 거절한다', async () => {
    for (const url of [
      'http://192.168.1.112:7125',
      'http://172.17.0.1:7130',
      'http://[::1]:7125',
      'http://8.8.8.8/?a=1',
      'http://8.8.8.8/#x',
      'http://user:pw@8.8.8.8',
      'file:///etc/passwd',
      'gopher://8.8.8.8',
      'not a url',
    ]) {
      await expect(
        assertPublicPrinterAddress('moonraker', url),
      ).rejects.toThrow();
    }
    await expect(
      assertPublicPrinterAddress('moonraker', 'http://8.8.8.8:7125'),
    ).resolves.toBeUndefined();
    await expect(
      assertPublicPrinterAddress('bambu', '10.0.0.5'),
    ).rejects.toThrow();
    await expect(
      assertPublicPrinterAddress('bambu', 'http://8.8.8.8'),
    ).rejects.toThrow();
    await expect(
      assertPublicPrinterAddress('bambu', '8.8.8.8'),
    ).resolves.toBeUndefined();
  });

  it('연결할 때 DNS가 내부 주소를 돌려주면 막는다(localhost)', async () => {
    const result = await new Promise<{ error: Error | null; address: unknown }>(
      (done) =>
        safeLookup('localhost', {}, (error, address) =>
          done({ error, address }),
        ),
    );
    expect(result.error?.message).toContain('내부망');
  });

  it('공인 IP는 lookup을 통과시킨다(all 옵션 형식 유지)', async () => {
    const addresses = await new Promise<LookupAddress[]>((done, fail) =>
      safeLookup('8.8.8.8', { all: true }, (error, address) =>
        error ? fail(error) : done(address as LookupAddress[]),
      ),
    );
    expect(addresses[0].address).toBe('8.8.8.8');
  });
});
