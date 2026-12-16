# 프린터 중계 (relay)

서버(gsmsv)와 프린터가 다른 망에 있을 때, 프린터와 **같은 와이파이의 노트북**에서 실행한다.
서버 → Cloudflare 임시 터널 → 이 중계 → 프린터(Moonraker) 순서로 전달된다.
중계는 `X-Api-Key`가 `RELAY_KEY`와 같은 요청만 프린터로 넘긴다. 터널 주소가 새어도 키 없이는 프린터를 조작할 수 없다.

## 준비

- Node 18 이상
- cloudflared: macOS `brew install cloudflared`, Windows `winget install --id Cloudflare.cloudflared`
- 키 만들기: `node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"`

## 실행

```bash
PRINTER_URL=http://192.168.1.112:7125 RELAY_KEY=<만든 키> node relay/relay.mjs
```

Windows PowerShell에서는 아래처럼 실행한다.

```powershell
$env:PRINTER_URL="http://192.168.1.112:7125"; $env:RELAY_KEY="<만든 키>"; node relay/relay.mjs
```

실행하면 `터널 주소: https://xxxx.trycloudflare.com`이 출력된다. 이 주소와 키를 서버에 넣는다.

- **등록 프린터로 쓸 때:** `PATCH /printer/:id`에 `{ "url": "<터널 주소>", "apiKey": "<키>" }`를 보낸다.
- **서버 기본 프린터로 쓸 때:** 서버 `.env`에 `MOONRAKER_URL=<터널 주소>`, `MOONRAKER_API_KEY=<키>`를 넣고 app 컨테이너를 다시 만든다.

## 주의

- 임시 터널 주소는 cloudflared를 다시 켤 때마다 바뀐다. 노트북을 재시작하면 새 주소를 위처럼 다시 넣는다. 시연 중에는 노트북 절전을 끈다.
- 터널 주소와 키는 채팅, 문서, 스크린샷에 올리지 않는다.
