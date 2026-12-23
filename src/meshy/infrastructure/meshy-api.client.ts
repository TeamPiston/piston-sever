import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';

export type MeshyTaskStatus =
  | 'PENDING'
  | 'IN_PROGRESS'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'EXPIRED';

export interface MeshyModelUrls {
  stl?: string;
  glb?: string;
  fbx?: string;
  obj?: string;
  usdz?: string;
}

export interface MeshyTaskResult {
  status: MeshyTaskStatus;
  progress: number;
  modelUrls?: MeshyModelUrls;
  thumbnailUrl?: string;
  taskError?: string;
}

interface RawMeshyTask {
  status: MeshyTaskStatus;
  progress: number;
  model_urls?: MeshyModelUrls;
  thumbnail_url?: string;
  task_error?: { message?: string };
}

const MESHY_BASE_URL = 'https://api.meshy.ai';

/**
 * 미리보기를 색 있는 모델(GLB)로 보여주려고 한 번의 요청에서 텍스처까지 만든다(20 → 30크레딧).
 * 출력은 단색 필라멘트라 STL을 그대로 쓴다.
 */
const TEXTURE_OPTION = { should_texture: true, texture_model: 'meshy-7' };

@Injectable()
export class MeshyApiClient {
  constructor(private readonly configService: ConfigService) {}

  async createTextTo3DTask(prompt: string): Promise<string> {
    const response = await axios.post<{ result: string }>(
      `${MESHY_BASE_URL}/openapi/v2/text-to-3d`,
      { prompt, ...TEXTURE_OPTION, ...this.modelOption() },
      { headers: this.authHeaders() },
    );
    return response.data.result;
  }

  async getTextTo3DTask(taskId: string): Promise<MeshyTaskResult> {
    const response = await axios.get<RawMeshyTask>(
      `${MESHY_BASE_URL}/openapi/v2/text-to-3d/${taskId}`,
      { headers: this.authHeaders() },
    );
    return this.toTaskResult(response.data);
  }

  /** texturePrompt(최대 800자)는 텍스처만 안내한다. 비어 있으면 보내지 않는다. */
  async createImageTo3DTask(
    imageUrl: string,
    texturePrompt = '',
  ): Promise<string> {
    const response = await axios.post<{ result: string }>(
      `${MESHY_BASE_URL}/openapi/v1/image-to-3d`,
      {
        image_url: imageUrl,
        ...TEXTURE_OPTION,
        ...this.modelOption(),
        ...(texturePrompt ? { texture_prompt: texturePrompt } : {}),
      },
      { headers: this.authHeaders() },
    );
    return response.data.result;
  }

  async getImageTo3DTask(taskId: string): Promise<MeshyTaskResult> {
    const response = await axios.get<RawMeshyTask>(
      `${MESHY_BASE_URL}/openapi/v1/image-to-3d/${taskId}`,
      { headers: this.authHeaders() },
    );
    return this.toTaskResult(response.data);
  }

  async downloadModel(url: string): Promise<Buffer> {
    const response = await axios.get<ArrayBuffer>(url, {
      responseType: 'arraybuffer',
    });
    return Buffer.from(response.data);
  }

  private toTaskResult(raw: RawMeshyTask): MeshyTaskResult {
    return {
      status: raw.status,
      progress: raw.progress,
      modelUrls: raw.model_urls,
      thumbnailUrl: raw.thumbnail_url,
      taskError: raw.task_error?.message,
    };
  }

  private authHeaders(): Record<string, string> {
    const apiKey = this.configService.get<string>('MESHY_API_KEY', '');
    if (!apiKey) {
      throw new Error('MESHY_API_KEY가 설정되지 않았습니다.');
    }
    return { Authorization: `Bearer ${apiKey}` };
  }

  /** MESHY_AI_MODEL(예: meshy-6-lite, 텍스처 포함 15크레딧)이 있으면 쓰고, 없으면 Meshy 기본 모델(latest, 30크레딧). */
  private modelOption(): { ai_model?: string } {
    const model = this.configService.get<string>('MESHY_AI_MODEL');
    return model ? { ai_model: model } : {};
  }
}
