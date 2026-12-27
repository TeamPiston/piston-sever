# 3D 프린터 파이프라인 구현 스펙

## 결정 사항 요약

| 항목                   | 결정                                                                                                                                                    |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Queue 방식             | 단일 큐 + 단계별 Job (generate→slice→print)                                                                                                             |
| 실패 처리              | BullMQ `attempts: 3` 자동 재시도                                                                                                                        |
| 상태 조회              | `GET /api/prints/current` (사용자별 진행 중인 PrintTask 반환, [#19](https://github.com/TeamPiston/piston-sever/issues/19)로 `/3d/jobs/:jobId`에서 변경) |
| 파일 저장              | `OUTPUT_DIR` 환경변수 경로에 영구 보관                                                                                                                  |
| 배포                   | Docker + docker-compose (Redis 포함)                                                                                                                    |
| OpenSCAD 경로          | `OPENSCAD_BIN` 환경변수 (Dockerfile에 설치, 로컬 맥에서 오버라이드)                                                                                     |
| 슬라이서 경로          | `QIDI_STUDIO_BIN` 환경변수 (QIDI Studio CLI, Dockerfile에 설치)                                                                                         |
| 슬라이서 프로필        | QIDI Studio에 들어 있는 X-Max 4 공식 설정 (`QIDI_PROFILE_DIR`)                                                                                          |
| Moonraker              | `MOONRAKER_URL` 환경변수                                                                                                                                |
| 폴더 구조              | 모듈별 `domain/application/infrastructure` 분리                                                                                                         |
| openai 모듈            | OpenAI 클라이언트 Provider만 담당                                                                                                                       |
| Queue Worker           | `queue` 모듈 단일 Processor에 전체 파이프라인 집중                                                                                                      |
| API 컨트롤러           | `queue` 모듈에 배치                                                                                                                                     |
| HardcodedScadGenerator | prompt를 주석으로 포함한 20mm 큐브 반환                                                                                                                 |

---

## 환경변수 목록

```env
# 생성기 선택 (hardcoded | gpt)
SCAD_GENERATOR=hardcoded

# OpenAI (SCAD_GENERATOR=gpt 일 때만 필요)
OPENAI_API_KEY=

# Moonraker
MOONRAKER_URL=http://192.168.x.x:7125

# 파일 저장 경로
OUTPUT_DIR=./output

# 바이너리 경로 (Dockerfile 기본값 사용, 로컬 맥에서 오버라이드)
OPENSCAD_BIN=/usr/bin/openscad
QIDI_STUDIO_BIN=/opt/qidi-studio/AppRun

# Redis
REDIS_HOST=redis
REDIS_PORT=6379

# 출력 제한 (같은 사람은 Gmail 점·+별칭을 합쳐 센다)
PRINT_DAILY_LIMIT=3            # 하루 출력 요청 수
PRINT_ALLOWED_EMAILS=          # 쉼표로 구분. 비우면 모두 출력 가능
PRINT_ADMIN_EMAILS=            # 기본 프린터 판을 치웠다고 확인할 수 있는 관리자
```

- 출력은 1인당 진행 중 1건이다. 프린터로 보내기 전에 프린터가 비었는지(`standby`) 확인하고,
  끝난 출력이 남아 있으면 `POST /api/prints/:id/bed-cleared`(작업 주인) 또는
  `POST /api/prints/bed-cleared`(관리자)로 판을 치웠다고 확인해야 다음 출력이 시작된다.
  기다리는 이유는 `waitingReason`(PRINTER_BUSY, BED_NOT_CLEARED, PRINTER_OFFLINE)으로 내려간다.
- 사용자가 등록한 프린터 주소는 내부망·로컬 IP(DNS 결과 포함)와 `?`·`#`를 받지 않는다.

---

## 최종 폴더 구조

```
src/
├── openai/
│   ├── openai.module.ts          # OpenAI 클라이언트 Provider export
│   └── openai.provider.ts        # useFactory로 OpenAI 인스턴스 생성
│
├── openscad/
│   ├── domain/
│   │   └── ports/
│   │       └── scad-generator.port.ts        # interface ScadGeneratorPort
│   ├── application/
│   │   └── openscad.service.ts               # SCAD 생성 → STL 변환 오케스트레이션
│   ├── infrastructure/
│   │   └── adapters/
│   │       ├── hardcoded-scad.generator.ts   # HardcodedScadGenerator
│   │       └── gpt-scad.generator.ts         # GptScadGenerator
│   └── openscad.module.ts
│
├── slicer/
│   ├── application/
│   │   └── slicer.service.ts                 # STL → G-code 오케스트레이션
│   ├── infrastructure/
│   │   └── qidi-studio.adapter.ts            # QIDI Studio CLI 실행
│   ├── profiles/
│   │   └── qidi_max4.def.json                # Qidi Max 4 슬라이싱 프로필
│   └── slicer.module.ts
│
├── printer/
│   ├── application/
│   │   └── printer.service.ts                # G-code 전송 오케스트레이션
│   ├── infrastructure/
│   │   └── moonraker.adapter.ts              # Moonraker REST API 호출
│   └── printer.module.ts
│
├── queue/
│   ├── application/
│   │   └── queue.service.ts                  # Job 추가, 상태 조회
│   ├── infrastructure/
│   │   └── print-job.processor.ts            # BullMQ Processor (전체 파이프라인)
│   ├── entities/print-task.entity.ts         # PrintTask (DB 영속화)
│   ├── print-tasks.controller.ts             # POST /api/prints, GET /api/prints/current, GET·DELETE /api/prints/:id
│   └── queue.module.ts
│
├── app.module.ts
└── main.ts
```

---

## 핵심 인터페이스 및 타입

### ScadGeneratorPort

```typescript
// openscad/domain/ports/scad-generator.port.ts
export interface ScadGeneratorPort {
  generate(prompt: string): Promise<string>;
}
export const SCAD_GENERATOR_PORT = 'SCAD_GENERATOR_PORT';
```

### Job Data 구조

```typescript
// queue 내부에서 사용
interface PrintJobData {
  printTaskId: number;
  userId: string;
  prompt: string;
  stage: 'generate' | 'slice' | 'print' | 'printing' | 'done';
  scadPath?: string;
  stlPath?: string;
  gcodePath?: string;
}
```

### API 요청/응답

> [#19](https://github.com/TeamPiston/piston-sever/issues/19): `piston-web-client`가 기대하는 계약에 맞춰 `/3d/*`에서 `/api/prints*`로 변경.

```typescript
// POST /api/prints (인증 필요, userId는 액세스 토큰에서 추출)
// Request
{
  artworkName: string;
  printerId?: string;
  meshyTaskId?: string;
  colorMode?: 'single' | 'multi';
  slot?: number;      // 단색 Box 칸 0~3
  sizeMm?: number;    // 가장 긴 변 20~340, 기본 80
  support?: boolean;
  settings?: {        // 생략한 값은 QIDI 0.20mm Standard·Generic PLA 기본값
    layerHeight?: number;   // 0.08~0.32 (기본 0.2)
    infillDensity?: number; // 0~100 % (기본 15)
    infillPattern?: 'grid' | 'gyroid' | 'honeycomb' | 'cubic' | 'triangles' | 'line' | 'zig-zag' | 'lightning' | 'adaptivecubic' | 'tri-hexagon' | 'concentric' | '3dhoneycomb'; // 기본 grid
    wallLoops?: number;     // 1~10 (기본 2)
    topLayers?: number;     // 0~20 (기본 5)
    bottomLayers?: number;  // 0~20 (기본 3)
    supportType?: 'tree' | 'normal'; // support가 true일 때만, 기본 tree
    brim?: 'auto' | 'none' | 'outer'; // 기본 auto
    ironing?: boolean;      // 윗면 다림질, 기본 끔
    nozzleTemp?: number;    // 190~240 °C (기본 220, 첫 층 포함)
    bedTemp?: number;       // 40~80 °C (기본 55, 첫 층 포함)
    vividColors?: boolean;  // 컬러 출력: 탁한 색도 같은 계열 Box 색으로(어두운 남색→파랑, 갈색→빨강도 됨). 기본 끔
  };
}

// Response: PrintTask
{
  id: number;
  userId: string;
  artworkName: string;
  modelUrl: string | null;
  printerName: string | null;
  printingMethod: string | null;
  filamentRemaining: string | null;
  failureReason: string | null;
  stoppedAt: string | null;
  status: 'PRINTING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
  progress: number;
  remainingMinutes: number;
  estimatedEndTime: string;
  createdAt: string;
}

// GET /api/prints/current
// Response: 200 application/json, PrintTask | null (현재 사용자의 진행 중(PRINTING)인 작업 1건, 없으면 본문 `null`)

// 출력 전 예상 시간 (인증 필요, Meshy 모델만)
// POST /api/prints/estimate { meshyTaskId | artworkId, colorMode?, sizeMm?, support?, settings?, printerId? }
//   → { id, status: 'pending' } (같은 설정은 1시간 동안 같은 결과를 재사용, 대기 3개 이상이면 503, 분당 10회)
// GET /api/prints/estimate/:id → { id, status: 'pending' } | { id, status: 'done', estimatedSeconds, filamentGrams } | { id, status: 'failed', message }
//   실제 출력과 같은 설정으로 슬라이싱만 한다(단색 수십 초~수 분, 컬러는 더 걸림). 결과는 서버 메모리에만 있어 재시작하면 사라진다.

// Feed 공개 작품 (인증 필요)
// GET /api/artworks[?mine=true] → Artwork[] (최신순 최대 100개, mine=true면 내가 공개한 것만)
// GET /api/artworks/:id → Artwork (없으면 404)
// POST /api/artworks { meshyTaskId, title(≤100), description?(≤1000) } → Artwork (내 Meshy 모델이 없으면 404, 이미 공개했으면 409)
// DELETE /api/artworks/:id → 204 (남의 작품이면 403, 모델 파일은 지우지 않음)
// POST /api/artworks/:id/like · DELETE /api/artworks/:id/like → { likeCount, liked } (여러 번 눌러도 한 번만 셈, 없는 작품 404)
// Artwork = { id, title, description, author(작성자 loginId), mine, meshyTaskId, modelUrl, thumbnailUrl?, glbUrl?, colored, likeCount, liked, createdAt }
// GET /api/prints/color-preview?…&vividColors=true 는 settings.vividColors를 켠 출력과 같은 색으로 미리 본다.
// 출력: POST /api/prints와 GET /api/prints/color-preview에 meshyTaskId 대신 artworkId를 보내면 공개 작품(작성자 모델)으로 출력한다.

// GET /api/prints/:id
// Response: 200 PrintTask (본인 소유 1건, 끝난 출력의 status·failureReason·stoppedAt 확인용), 없거나 남의 것이면 404

// DELETE /api/prints/:id
// Response: 204 No Content (본인 소유의 진행 중인 작업만 취소 가능)

// GET /api/users/me
// Response: { userId: string; loginId: string; email: string; createdAt: string }
// 계정이 삭제된 경우(토큰은 아직 유효) 401

// DELETE /api/users/me
// Response: 204 No Content (진행 중 출력 취소, 모든 세션 폐기, 사용자 데이터·업로드 파일 삭제)
```

---

## 파이프라인 흐름

```
POST /api/prints
  └─ QueueService.createPrintTask(userId, artworkName)
       └─ PrintTask DB row 생성 (status: 'PRINTING')
       └─ BullMQ Queue에 Job 추가 (jobId = printTaskId, stage: 'generate')

PrintJobProcessor.process(job)
  ├─ stage === 'generate'
  │    └─ OpenscadService.generateScad(prompt) → {printTaskId}.scad
  │    └─ OpenscadService.convertToStl({printTaskId}.scad) → {printTaskId}.stl
  │    └─ job.updateData({ stage: 'slice', stlPath }) + PrintTask.progress 갱신
  │
  ├─ stage === 'slice'
  │    └─ SlicerService.slice({printTaskId}.stl) → {printTaskId}.gcode
  │    └─ job.updateData({ stage: 'print', gcodePath }) + PrintTask.progress 갱신
  │
  └─ stage === 'print' | 'printing'
       └─ PrinterService.print({printTaskId}.gcode)
       └─ job.updateData({ stage: 'done' })

PrintJobProcessor (@OnWorkerEvent)
  ├─ 'completed' → PrintTask.status = 'COMPLETED'
  └─ 'failed'    → PrintTask.status = 'FAILED', failureReason 기록

DELETE /api/prints/:id
  └─ QueueService.cancelPrintTask(userId, printTaskId)
       └─ 대기 중 Job이면 제거, 이미 출력 중이면 PrinterService.cancel() 호출
       └─ PrintTask.status = 'CANCELLED'
```

> 단일 Processor에서 stage를 switch로 분기하여 순차 처리.
> `attempts: 3`으로 각 단계 실패 시 자동 재시도.

---

## ScadGenerator 교체 방법

`openscad.module.ts`에서 환경변수 `SCAD_GENERATOR`로 동적 선택:

```typescript
{
  provide: SCAD_GENERATOR_PORT,
  useFactory: (openai: OpenAI) => {
    return process.env.SCAD_GENERATOR === 'gpt'
      ? new GptScadGenerator(openai)
      : new HardcodedScadGenerator();
  },
  inject: [OPENAI_CLIENT],
}
```

`.env`에서 `SCAD_GENERATOR=gpt`로 바꾸는 것만으로 구현체 교체 가능.

---

## Docker 구성

### docker-compose.yml 서비스

- `app`: NestJS 앱 (OpenSCAD + QIDI Studio 설치된 이미지)
- `redis`: BullMQ용 Redis

### 볼륨

- `./output:/app/output` — 생성 파일 영구 보관

### 환경변수 오버라이드 (로컬 맥 개발)

```env
OPENSCAD_BIN=/Applications/OpenSCAD.app/Contents/MacOS/OpenSCAD
QIDI_STUDIO_BIN=/path/to/qidi-studio
REDIS_HOST=localhost
```

---

## 구현 순서

1. `openai` 모듈 — OpenAI Provider
2. `openscad` 모듈 — Port + 두 Adapter + Service (CLI 실행)
3. `slicer` 모듈 — QIDI Studio CLI Adapter + Service
4. `printer` 모듈 — Moonraker Adapter + Service
5. `queue` 모듈 — Processor + Service + Controller
6. `app.module.ts` — 전체 모듈 연결
7. `Dockerfile` + `docker-compose.yml`
8. `.env.example`
