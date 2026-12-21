# 프린터 SSH 터널

서버(gsmsv)와 프린터가 다른 망에 있어서, 프린터와 **같은 와이파이의 노트북**이 서버로 SSH 역방향 터널을 연다.
학교망이 Cloudflare 임시 터널(trycloudflare)을 막아서 이 방식을 쓴다.

```
app 컨테이너 → 172.17.0.1:7130 (서버 docker0) ⇠ SSH ⇠ 노트북 → 프린터 192.168.1.112:7125
                172.17.0.1:7131                                  → 프린터 192.168.1.112:80 (웹캠)
```

포트는 서버의 docker0 주소에만 열려서 인터넷에서는 보이지 않는다. 그래서 별도 키 없이 `MOONRAKER_URL=http://172.17.0.1:7130`을 쓴다.

## 노트북 (처음 한 번)

```bat
cd %USERPROFILE%
mkdir .ssh
ssh-keygen -t ed25519 -f .ssh/piston_relay -N ""
cd .ssh
type piston_relay.pub
```

출력된 공개키 한 줄을 서버 담당자에게 준다. 비밀키(`piston_relay`)는 주지 않는다.

## 노트북 (매번)

`printer-tunnel.bat`을 더블클릭하고 창을 열어 둔다. 끊기면 10초 뒤 다시 연결한다.
프린터 IP가 바뀌면 bat 파일의 `PRINTER_IP`를 고친다.

## 노트북 (한 번만): 꺼지지 않게, 켜지면 바로 연결

노트북이 잠들거나 창이 닫히면 서버가 프린터에 닿지 않는다(출력 요청이 "프린터에 연결할 수 없습니다"로 거절된다).

1. **절전 끄기**: 설정 → 시스템 → 전원 → 화면·절전을 전원 연결 시 "안 함". 제어판 → 전원 옵션 → 덮개를 닫을 때 → "아무 것도 안 함".
2. **켜지면 자동 실행**: `Win + R` → `shell:startup` → 열린 폴더에 `printer-tunnel.bat`의 바로 가기를 넣는다. 로그인하면 창이 자동으로 뜬다.
   - 로그인 없이 돌리려면 작업 스케줄러에서 "컴퓨터 시작 시", "사용자의 로그온 여부에 관계없이 실행"으로 bat을 등록한다.
3. **Windows 업데이트 재시작**: 활성 시간을 수업 시간으로 잡아 시연 중 재시작을 막는다.

## 서버 (설정되어 있음)

- `printer-relay` 계정: 셸 없음(`/usr/sbin/nologin`). `~/.ssh/authorized_keys`에 노트북 공개키를
  `restrict,port-forwarding,permitlisten="172.17.0.1:7130",permitlisten="172.17.0.1:7131"` 옵션으로 넣는다.
- `/etc/ssh/sshd_config.d/70-printer-relay.conf`:

  ```
  Match User printer-relay
      GatewayPorts clientspecified
      AllowTcpForwarding remote
      PermitListen 172.17.0.1:7130 172.17.0.1:7131
      PermitTTY no
      X11Forwarding no
      AllowAgentForwarding no
      ForceCommand /usr/sbin/nologin
      ClientAliveInterval 30
      ClientAliveCountMax 3
  ```

- `.env`: `MOONRAKER_URL=http://172.17.0.1:7130`, `MOONRAKER_API_KEY=` (비움),
  `WEBCAM_SNAPSHOT_URL=http://172.17.0.1:7131/webcam/?action=snapshot`
- 연결 확인: `ss -ltn | grep 713` 에 172.17.0.1:7130, 7131이 보이면 노트북이 붙어 있다.
