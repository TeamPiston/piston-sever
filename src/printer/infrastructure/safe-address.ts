import { BadRequestException } from '@nestjs/common';
import axios from 'axios';
import { lookup as dnsLookup, LookupAddress, promises as dns } from 'dns';
import * as http from 'http';
import * as https from 'https';
import { BlockList, isIP } from 'net';
import type { PrinterType } from '../entities/printer.entity';

/** 사용자가 등록한 프린터로 서버가 내부망(학교 프린터, Docker, 클라우드 메타데이터)에 요청하지 못하게 막는다. */
const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv6');
}

export function isBlockedIp(ip: string): boolean {
  // ::ffff:10.0.0.1 처럼 IPv6에 담긴 IPv4도 IPv4로 본다.
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  if (mapped) return blocked.check(mapped, 'ipv4');
  const family = isIP(ip);
  if (family === 0) return true;
  return blocked.check(ip, family === 4 ? 'ipv4' : 'ipv6');
}

const REJECT = '내부망·로컬 주소의 프린터는 등록할 수 없습니다.';

/**
 * 연결할 때마다 DNS 결과를 다시 확인한다(등록 뒤 DNS를 내부 주소로 바꾸는 공격 방지).
 * net/tls의 lookup 옵션 형식이다.
 */
export function safeLookup(
  hostname: string,
  options: { all?: boolean; family?: number },
  callback: (
    error: NodeJS.ErrnoException | null,
    address: string | LookupAddress[],
    family?: number,
  ) => void,
): void {
  dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, '');
    if (
      addresses.length === 0 ||
      addresses.some((a) => isBlockedIp(a.address))
    ) {
      return callback(new Error(REJECT), '');
    }
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
}

/** 사용자 프린터 전용 HTTP 클라이언트: 내부 주소 연결과 리다이렉트를 막는다. */
export const userPrinterHttp = axios.create({
  maxRedirects: 0,
  httpAgent: new http.Agent({ lookup: safeLookup }),
  httpsAgent: new https.Agent({ lookup: safeLookup }),
});

/**
 * 등록·수정·연결 테스트 전에 주소 형식과 DNS 결과를 확인한다.
 * Bambu는 호스트 이름만, 나머지는 http(s) 주소(쿼리·# 없이)만 받는다.
 */
export async function assertPublicPrinterAddress(
  type: PrinterType,
  address: string,
): Promise<void> {
  let host: string;
  if (type === 'bambu') {
    if (!/^[A-Za-z0-9.-]+$/.test(address)) {
      throw new BadRequestException(
        'Bambu 프린터 주소는 호스트 이름만 넣어 주세요.',
      );
    }
    host = address;
  } else {
    let url: URL;
    try {
      url = new URL(address);
    } catch {
      throw new BadRequestException('프린터 주소 형식이 올바르지 않습니다.');
    }
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      /[?#]/.test(address)
    ) {
      throw new BadRequestException(
        '프린터 주소는 http(s)://호스트[:포트] 형식으로, ?·#·계정 정보 없이 넣어 주세요.',
      );
    }
    host = url.hostname.replace(/^\[|\]$/g, '');
  }
  const addresses = isIP(host)
    ? [host]
    : await dns
        .lookup(host, { all: true })
        .then((list) => list.map((a) => a.address))
        .catch(() => {
          throw new BadRequestException('프린터 주소를 찾을 수 없습니다.');
        });
  if (addresses.some(isBlockedIp)) throw new BadRequestException(REJECT);
}
