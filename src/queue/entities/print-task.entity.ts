import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from 'typeorm';
import type { PrintSettings } from '../../slicer/application/print-settings';

/** 출력 요청 옵션(POST /api/prints 본문 중 artworkName 제외). */
export interface PrintRequestOptions {
  printerId?: string;
  meshyTaskId?: string;
  /** Feed 공개 작품 id. meshyTaskId 대신 다른 사람이 공개한 모델을 출력한다. */
  artworkId?: string;
  colorMode?: 'single' | 'multi';
  /** 단색 출력에 쓸 Box 칸(0부터) */
  slot?: number;
  /** 가장 긴 변(mm), Meshy 모델만 */
  sizeMm?: number;
  /** 자동 서포트 */
  support?: boolean;
  /** 층 높이·채움·온도 등 세부 출력 설정 */
  settings?: PrintSettings;
}

export type PrintTaskStatus = 'PRINTING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';

export type PrintWaitingReason =
  | 'PRINTER_BUSY'
  | 'BED_NOT_CLEARED'
  | 'PRINTER_OFFLINE';

@Entity('print_tasks')
export class PrintTask {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ name: 'user_id', type: 'bigint' })
  userId: string;

  /** 이 작업을 처리하는 BullMQ job의 id (취소 시 조회용, uuid). */
  @Column({ name: 'job_id', type: 'uuid', nullable: true })
  jobId: string | null;

  @Column({ name: 'artwork_name', type: 'varchar', length: 255 })
  artworkName: string;

  @Column({ name: 'model_url', type: 'varchar', length: 1024, nullable: true })
  modelUrl: string | null;

  @Column({
    name: 'printer_name',
    type: 'varchar',
    length: 255,
    nullable: true,
  })
  printerName: string | null;

  @Column({
    name: 'printing_method',
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  printingMethod: string | null;

  @Column({
    name: 'filament_remaining',
    type: 'varchar',
    length: 50,
    nullable: true,
  })
  filamentRemaining: string | null;

  @Column({
    name: 'failure_reason',
    type: 'varchar',
    length: 1024,
    nullable: true,
  })
  failureReason: string | null;

  @Column({
    name: 'stopped_at',
    type: 'timestamp',
    precision: 3,
    nullable: true,
  })
  stoppedAt: Date | null;

  @Column({ type: 'varchar', length: 20, default: 'PRINTING' })
  status: PrintTaskStatus;

  @Column({ type: 'int', default: 0 })
  progress: number;

  @Column({ name: 'remaining_minutes', type: 'int', default: 0 })
  remainingMinutes: number;

  @Column({
    name: 'estimated_end_time',
    type: 'varchar',
    length: 64,
    default: '',
  })
  estimatedEndTime: string;

  /** 슬라이서가 계산한 전체 출력 예상 시간(초). 남은 시간 계산의 기준. */
  @Column({ name: 'estimated_seconds', type: 'int', nullable: true })
  estimatedSeconds: number | null;

  /** 마지막으로 프린터 상태를 받아 온 시각. 프린터에 닿지 않으면 갱신되지 않는다. */
  @Column({ name: 'synced_at', type: 'timestamptz', nullable: true })
  syncedAt: Date | null;

  /**
   * 프린터로 보내기 전에 기다리는 이유. PRINTER_BUSY(다른 출력 중), BED_NOT_CLEARED(앞 출력물을
   * 치웠다는 확인 필요), PRINTER_OFFLINE(프린터에 닿지 않음). 기다리지 않으면 null.
   */
  @Column({
    name: 'waiting_reason',
    type: 'varchar',
    length: 30,
    nullable: true,
  })
  waitingReason: PrintWaitingReason | null;

  /** 처음 요청한 출력 옵션. 다시 출력할 때 그대로 쓴다. */
  @Column({ name: 'request_options', type: 'jsonb', nullable: true })
  requestOptions: PrintRequestOptions | null;

  @CreateDateColumn({
    name: 'created_at',
    type: 'timestamp',
    precision: 3,
    default: () => 'CURRENT_TIMESTAMP(3)',
  })
  createdAt: Date;
}
