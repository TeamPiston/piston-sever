import axios, { AxiosInstance } from 'axios';
import FormData from 'form-data';
import {
  BoxSlot,
  PrinterJob,
  PrinterPort,
} from '../../domain/ports/printer.port';

export class MoonrakerAdapter implements PrinterPort {
  private readonly headers: Record<string, string>;

  /** apiKey는 Moonraker 자체 인증용 X-Api-Key로 보낸다. */
  constructor(
    private readonly url: string,
    apiKey?: string | null,
    private readonly http: AxiosInstance = axios,
  ) {
    this.headers = apiKey ? { 'X-Api-Key': apiKey } : {};
  }

  async uploadGcode(gcode: Buffer, filename: string): Promise<void> {
    const formData = new FormData();
    formData.append('file', gcode, filename);
    await this.http.post(`${this.url}/server/files/upload`, formData, {
      headers: { ...formData.getHeaders(), ...this.headers },
    });
  }

  async startPrint(filename: string): Promise<void> {
    await this.http.post(
      `${this.url}/printer/print/start`,
      { filename },
      { headers: this.headers },
    );
  }

  async cancelPrint(): Promise<void> {
    await this.http.post(`${this.url}/printer/print/cancel`, undefined, {
      headers: this.headers,
    });
  }

  /** Klipper는 출력이 끝나도 print_stats를 complete로 남긴다. 지우면 standby가 된다. */
  async resetFinishedJob(): Promise<void> {
    await this.http.post(
      `${this.url}/printer/gcode/script`,
      { script: 'SDCARD_RESET_FILE' },
      { headers: this.headers, timeout: 10_000 },
    );
  }

  async getJob(): Promise<PrinterJob> {
    const response = await this.http.get<{
      result: {
        status: {
          print_stats: {
            state: string;
            filename: string;
            print_duration: number;
            message: string;
          };
          virtual_sdcard: { progress: number };
        };
      };
    }>(`${this.url}/printer/objects/query?print_stats&virtual_sdcard`, {
      headers: this.headers,
      timeout: 5000,
    });
    const { print_stats: stats, virtual_sdcard: sdcard } =
      response.data.result.status;
    return {
      state: stats.state,
      filename: stats.filename,
      progress: sdcard.progress,
      printDurationSec: stats.print_duration,
      message: stats.message,
    };
  }

  async getJobResult(filename: string, since: Date): Promise<string | null> {
    const response = await this.http.get<{
      result: { jobs: { filename: string; status: string }[] };
    }>(`${this.url}/server/history/list`, {
      params: {
        limit: 50,
        order: 'desc',
        since: Math.floor(since.getTime() / 1000),
      },
      headers: this.headers,
      timeout: 5000,
    });
    return (
      response.data.result.jobs.find((job) => job.filename === filename)
        ?.status ?? null
    );
  }

  /** QIDI 펌웨어의 box_extras에서 첫 번째 연결된 Box의 칸 정보를, save_variables에서 도구→칸 연결을 읽는다. */
  async getBoxSlots(): Promise<BoxSlot[]> {
    const response = await this.http.get<{
      result: {
        status: {
          box_extras?: { boxes?: QidiBox[] };
          save_variables?: { variables?: Record<string, unknown> };
        };
      };
    }>(`${this.url}/printer/objects/query?box_extras&save_variables`, {
      headers: this.headers,
      timeout: 5000,
    });
    const { box_extras, save_variables } = response.data.result.status;
    return boxSlotsFrom(box_extras?.boxes ?? [], save_variables?.variables);
  }

  async getStatus(): Promise<string> {
    try {
      const response = await this.http.get<{ result?: { state?: string } }>(
        `${this.url}/printer/info`,
        { headers: this.headers, timeout: 5000 },
      );
      return response.data.result?.state ?? 'unknown';
    } catch {
      return 'offline';
    }
  }
}

interface QidiBox {
  is_online: number;
  filament_info?: {
    index: number;
    filament_type: string;
    color_rgb_str?: string[];
  }[];
  [key: `box_inserted_${number}`]: number;
}

/**
 * 연결된 첫 Box의 칸(0~3) 정보. box_inserted_N이 1이면 필라멘트가 꽂혀 있다.
 * 도구 번호는 save_variables의 value_tN = 'slotK'(도구 N이 칸 K로 출력)에서 거꾸로 찾는다. 연결 정보가 없으면 칸 번호와 같다.
 */
export function boxSlotsFrom(
  boxes: QidiBox[],
  variables: Record<string, unknown> = {},
): BoxSlot[] {
  const box = boxes.find((candidate) => candidate.is_online === 1);
  const links = Object.entries(variables).flatMap(([key, value]) => {
    const tool = /^value_t(\d+)$/.exec(key)?.[1];
    const slot =
      typeof value === 'string' ? /^slot(\d+)$/.exec(value)?.[1] : undefined;
    return tool && slot ? [{ tool: Number(tool), slot: Number(slot) }] : [];
  });
  const toolFor = (slot: number) =>
    links.length === 0
      ? slot
      : links
          .filter((link) => link.slot === slot)
          .sort((a, b) => a.tool - b.tool)[0]?.tool;
  return (box?.filament_info ?? []).map((info) => ({
    slot: info.index,
    inserted: box?.[`box_inserted_${info.index}`] === 1,
    material: info.filament_type,
    color: info.color_rgb_str?.[0] ?? '#FFFFFF',
    tool: toolFor(info.index),
  }));
}
