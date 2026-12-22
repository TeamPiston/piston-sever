import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as fs from 'fs/promises';
import type { BucketItem } from 'minio';
import { Client, S3Error } from 'minio';
import type { Readable } from 'stream';
import { MINIO_CLIENT } from '../infrastructure/minio-client.provider';

const NOT_FOUND_CODES = new Set(['NoSuchKey', 'NotFound']);

/**
 * 파일 출력 경로 및 MinIO 오브젝트 스토리지 업로드 관련 공통 기능을 제공하는 서비스.
 */
@Injectable()
export class FilesService implements OnModuleInit {
  private readonly logger = new Logger(FilesService.name);

  constructor(
    private readonly configService: ConfigService,
    @Inject(MINIO_CLIENT) private readonly minioClient: Client,
  ) {}

  /**
   * 앱 부팅 시 설정된 버킷(MINIO_BUCKET)이 없으면 생성한다(로컬/개발 편의용).
   */
  async onModuleInit(): Promise<void> {
    const bucket = this.configService.get<string>(
      'MINIO_BUCKET',
      'piston-files',
    );
    const exists = await this.minioClient.bucketExists(bucket);
    if (!exists) {
      await this.minioClient.makeBucket(bucket);
      this.logger.log(`MinIO 버킷 생성: ${bucket}`);
    }
  }

  /**
   * 설정된 출력 디렉터리(OUTPUT_DIR, 기본값 './output')를 조회하고,
   * 존재하지 않으면 재귀적으로 생성한 뒤 경로를 반환한다.
   */
  async resolveOutputDir(): Promise<string> {
    const outputDir = this.configService.get<string>('OUTPUT_DIR', './output');
    await fs.mkdir(outputDir, { recursive: true });
    return outputDir;
  }

  /**
   * 버퍼 데이터를 MinIO의 지정된 key로 업로드하고 공개 접근 URL을 반환한다.
   */
  async uploadBuffer(
    key: string,
    buffer: Buffer,
    mimeType: string,
  ): Promise<string> {
    const bucket = this.configService.get<string>(
      'MINIO_BUCKET',
      'piston-files',
    );
    await this.minioClient.putObject(bucket, key, buffer, buffer.length, {
      'Content-Type': mimeType,
    });
    return this.buildPublicUrl(bucket, key);
  }

  /**
   * 설정된 버킷의 오브젝트를 스트림으로 연다. 다른 버킷이거나 오브젝트가 없으면 null.
   */
  async openObject(
    bucket: string,
    key: string,
  ): Promise<{ stream: Readable; contentType: string; size: number } | null> {
    if (
      bucket !== this.configService.get<string>('MINIO_BUCKET', 'piston-files')
    ) {
      return null;
    }
    try {
      const stat = await this.minioClient.statObject(bucket, key);
      return {
        stream: await this.minioClient.getObject(bucket, key),
        contentType:
          (stat.metaData['content-type'] as string | undefined) ??
          'application/octet-stream',
        size: stat.size,
      };
    } catch (error) {
      if (error instanceof S3Error && NOT_FOUND_CODES.has(error.code ?? '')) {
        return null;
      }
      throw error;
    }
  }

  /** 설정된 버킷에 key 오브젝트가 있는지 확인한다. */
  async exists(key: string): Promise<boolean> {
    const bucket = this.configService.get<string>(
      'MINIO_BUCKET',
      'piston-files',
    );
    try {
      await this.minioClient.statObject(bucket, key);
      return true;
    } catch (error) {
      if (error instanceof S3Error && NOT_FOUND_CODES.has(error.code ?? '')) {
        return false;
      }
      throw error;
    }
  }

  /** 설정된 버킷의 key 오브젝트를 버퍼로 읽는다. */
  async downloadBuffer(key: string): Promise<Buffer> {
    const bucket = this.configService.get<string>(
      'MINIO_BUCKET',
      'piston-files',
    );
    const stream = await this.minioClient.getObject(bucket, key);
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks);
  }

  /**
   * 로컬 디스크의 파일을 MinIO의 지정된 key로 업로드하고 공개 접근 URL을 반환한다.
   */
  async uploadFile(key: string, filePath: string): Promise<string> {
    const bucket = this.configService.get<string>(
      'MINIO_BUCKET',
      'piston-files',
    );
    await this.minioClient.fPutObject(bucket, key, filePath);
    return this.buildPublicUrl(bucket, key);
  }

  /**
   * 지정한 key들의 오브젝트를 MinIO에서 삭제한다. 존재하지 않는 key는 무시된다.
   */
  async removeObjects(keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    const bucket = this.configService.get<string>(
      'MINIO_BUCKET',
      'piston-files',
    );
    await this.minioClient.removeObjects(bucket, keys);
  }

  /**
   * prefix로 시작하는 모든 오브젝트를 MinIO에서 삭제한다.
   */
  async removeByPrefix(prefix: string): Promise<void> {
    const objects = await this.listByPrefix(prefix);
    await this.removeObjects(objects.map(({ key }) => key));
  }

  /**
   * prefix로 시작하는 오브젝트의 키, 공개 URL, 수정 시각을 돌려준다.
   */
  async listByPrefix(
    prefix: string,
  ): Promise<{ key: string; url: string; lastModified: Date }[]> {
    const bucket = this.configService.get<string>(
      'MINIO_BUCKET',
      'piston-files',
    );
    const objects: { key: string; url: string; lastModified: Date }[] = [];
    const stream = this.minioClient.listObjectsV2(bucket, prefix, true);
    for await (const item of stream as AsyncIterable<BucketItem>) {
      if (item.name) {
        objects.push({
          key: item.name,
          url: this.buildPublicUrl(bucket, item.name),
          lastModified: item.lastModified ?? new Date(0),
        });
      }
    }
    return objects;
  }

  /** 오브젝트의 공개 URL(존재 여부는 확인하지 않는다). */
  publicUrl(key: string): string {
    return this.buildPublicUrl(
      this.configService.get<string>('MINIO_BUCKET', 'piston-files'),
      key,
    );
  }

  private buildPublicUrl(bucket: string, key: string): string {
    const publicUrl = this.configService.get<string>(
      'MINIO_PUBLIC_URL',
      'http://localhost:9000',
    );
    return `${publicUrl}/${bucket}/${key}`;
  }
}
