import axios from 'axios';
import FormData from 'form-data';
import { PrinterPort } from '../../domain/ports/printer.port';

export class MoonrakerAdapter implements PrinterPort {
  private readonly headers: Record<string, string>;

  /** apiKey는 Moonraker 자체 인증이나 중계 프로그램(relay/)이 확인하는 X-Api-Key로 보낸다. */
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
