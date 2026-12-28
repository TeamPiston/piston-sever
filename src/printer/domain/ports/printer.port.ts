/** 프린터가 지금(또는 마지막으로) 출력한 작업. */
export interface PrinterJob {
  /** Klipper print_stats.state: standby | printing | paused | complete | cancelled | error */
  state: string;
  filename: string;
  /** 0~1 */
  progress: number;
  printDurationSec: number;
  message: string;
}

/** QIDI Box 한 칸(0부터). */
export interface BoxSlot {
  slot: number;
  /** 필라멘트가 꽂혀 있는지 */
  inserted: boolean;
  /** PLA, PETG … */
  material: string;
  /** #RRGGBB */
  color: string;
  /**
   * 이 칸으로 출력하는 G-code 도구 번호(T0~T3). QIDI는 도구→칸 연결을 따로 저장하고(앱·화면에서 출력하면 바뀐다)
   * G-code의 Tn을 그 연결대로 보낸다. 어느 도구도 이 칸을 가리키지 않으면 undefined(이 칸으로는 출력할 수 없다).
   */
  tool?: number;
}

export interface PrinterPort {
  uploadGcode(gcode: Buffer, filename: string): Promise<void>;
  startPrint(filename: string): Promise<void>;
  getStatus(): Promise<string>;
  cancelPrint(): Promise<void>;
  /** 출력 진행 상황. 지원하지 않는 프린터는 구현하지 않는다. */
  getJob?(): Promise<PrinterJob>;
  /**
   * since 이후 filename 출력의 최종 결과(프린터 기록). 기록이 없으면 null.
   * Moonraker: completed | cancelled | error | klippy_shutdown | klippy_disconnect | server_exit | in_progress
   */
  getJobResult?(filename: string, since: Date): Promise<string | null>;
  /** 다색 필라멘트 장치(QIDI Box) 칸 정보. 없거나 지원하지 않으면 구현하지 않거나 빈 배열. */
  getBoxSlots?(): Promise<BoxSlot[]>;
  /** 끝난 출력 기록을 지워 다음 출력을 받을 수 있게 한다(판을 치웠다는 확인 뒤에만 부른다). */
  resetFinishedJob?(): Promise<void>;
}
