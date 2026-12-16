import axios from 'axios';
import { PrinterPort } from '../../domain/ports/printer.port';

export class PrusaLinkAdapter implements PrinterPort {
  constructor(
    private readonly url: string,
    private readonly apiKey: string,
  ) {}

  async uploadGcode(gcode: Buffer, filename: string): Promise<void> {
    await axios.put(`${this.url}/api/v1/files/local/${filename}`, gcode, {
      headers: {
        'X-Api-Key': this.apiKey,
        'Content-Type': 'application/octet-stream',
        'Print-After-Upload': '?0',
        Overwrite: '?1',
      },
    });
  }

  async startPrint(filename: string): Promise<void> {
    await axios.post(`${this.url}/api/v1/files/local/${filename}`, undefined, {
      headers: { 'X-Api-Key': this.apiKey },
    });
  }

  async cancelPrint(): Promise<void> {
    const headers = { 'X-Api-Key': this.apiKey };
    // PrusaLink v1은 취소에 현재 작업 id가 필요하다. 진행 중인 작업이 없으면 204를 준다.
    const response = await axios.get<{ id?: number } | ''>(
      `${this.url}/api/v1/job`,
      { headers },
    );
    const jobId = response.data ? response.data.id : undefined;
    if (jobId === undefined) return;
    await axios.delete(`${this.url}/api/v1/job/${jobId}`, { headers });
  }

  async getStatus(): Promise<string> {
    try {
      const response = await axios.get<{ printer?: { state?: string } }>(
        `${this.url}/api/v1/status`,
        {
          headers: { 'X-Api-Key': this.apiKey },
          timeout: 5000,
        },
      );
      return response.data.printer?.state ?? 'unknown';
    } catch {
      return 'offline';
    }
  }
}
