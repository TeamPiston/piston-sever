import axios from 'axios';
import FormData from 'form-data';
import { PrinterJob, PrinterPort } from '../../domain/ports/printer.port';

export class MoonrakerAdapter implements PrinterPort {
  private readonly headers: Record<string, string>;

  /** apiKey는 Moonraker 자체 인증용 X-Api-Key로 보낸다. */
  constructor(
    private readonly url: string,
    apiKey?: string | null,
  ) {
    this.headers = apiKey ? { 'X-Api-Key': apiKey } : {};
  }

  async uploadGcode(gcode: Buffer, filename: string): Promise<void> {
    const formData = new FormData();
    formData.append('file', gcode, filename);
    await axios.post(`${this.url}/server/files/upload`, formData, {
      headers: { ...formData.getHeaders(), ...this.headers },
    });
  }

  async startPrint(filename: string): Promise<void> {
    await axios.post(
      `${this.url}/printer/print/start`,
      { filename },
      { headers: this.headers },
    );
  }

  async cancelPrint(): Promise<void> {
    await axios.post(`${this.url}/printer/print/cancel`, undefined, {
      headers: this.headers,
    });
  }

  async getJob(): Promise<PrinterJob> {
    const response = await axios.get<{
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
    const response = await axios.get<{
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

  async getStatus(): Promise<string> {
    try {
      const response = await axios.get<{ result?: { state?: string } }>(
        `${this.url}/printer/info`,
        { headers: this.headers, timeout: 5000 },
      );
      return response.data.result?.state ?? 'unknown';
    } catch {
      return 'offline';
    }
  }
}
