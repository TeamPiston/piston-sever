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

export interface PrinterPort {
  uploadGcode(gcode: Buffer, filename: string): Promise<void>;
  startPrint(filename: string): Promise<void>;
  getStatus(): Promise<string>;
  cancelPrint(): Promise<void>;
  /** 출력 진행 상황. 지원하지 않는 프린터는 구현하지 않는다. */
  getJob?(): Promise<PrinterJob>;
}
