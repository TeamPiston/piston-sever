// 프린터와 같은 와이파이의 노트북에서 실행하는 중계 프로그램. 의존성 없음(Node 18+).
// X-Api-Key가 맞는 요청만 프린터(Moonraker)로 넘기고, cloudflared 임시 터널로 외부에 연다.
import { spawn } from 'node:child_process';
import { timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import { pathToFileURL } from 'node:url';

export function createRelay({ printerUrl, relayKey }) {
  const target = new URL(printerUrl);
  const expected = Buffer.from(relayKey);

  return http.createServer((req, res) => {
    const given = Buffer.from(String(req.headers['x-api-key'] ?? ''));
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      res.writeHead(401).end('invalid relay key');
      return;
    }
    const headers = { ...req.headers, host: target.host };
    delete headers['x-api-key'];
    const upstream = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        path: req.url,
        method: req.method,
        headers,
      },
      (printerRes) => {
        res.writeHead(printerRes.statusCode ?? 502, printerRes.headers);
        printerRes.pipe(res);
      },
    );
    upstream.on('error', (error) => {
      if (!res.headersSent) res.writeHead(502);
      res.end(`printer unreachable: ${error.message}`);
    });
    req.pipe(upstream);
  });
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { PRINTER_URL, RELAY_KEY, PORT = '7130' } = process.env;
  if (!PRINTER_URL || !RELAY_KEY || RELAY_KEY.length < 16) {
    console.error(
      'PRINTER_URL과 16자 이상의 RELAY_KEY가 필요합니다. relay/README.md를 보세요.',
    );
    process.exit(1);
  }

  createRelay({ printerUrl: PRINTER_URL, relayKey: RELAY_KEY }).listen(
    Number(PORT),
    '127.0.0.1',
    () => console.log(`중계 시작: 127.0.0.1:${PORT} → ${PRINTER_URL}`),
  );

  const tunnel = spawn('cloudflared', [
    'tunnel',
    '--url',
    `http://127.0.0.1:${PORT}`,
  ]);
  let lastLog = '';
  tunnel.stderr.on('data', (chunk) => {
    lastLog = String(chunk);
    // api.trycloudflare.com은 터널 요청 주소라 오류 메시지에도 나온다.
    const url = lastLog.match(/https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/);
    if (url) console.log(`\n터널 주소: ${url[0]}\n→ 서버 프린터 URL에 이 주소를 넣으세요.\n`);
  });
  tunnel.on('error', (error) => {
    console.error(`cloudflared를 실행하지 못했습니다: ${error.message}`);
    process.exit(1);
  });
  tunnel.on('exit', (code) => {
    console.error(`cloudflared가 종료되었습니다(code ${code}).\n${lastLog}`);
    process.exit(1);
  });
}
