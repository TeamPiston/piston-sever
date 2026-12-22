import type { ConfigService } from '@nestjs/config';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import type { FilesService } from '../../files/application/files.service';
import type { QidiStudioAdapter } from '../infrastructure/qidi-studio.adapter';
import { SlicerService } from './slicer.service';

describe('SlicerService.estimatedSeconds', () => {
  const service = new SlicerService(
    {} as QidiStudioAdapter,
    {} as FilesService,
    {} as ConfigService,
  );

  it('QIDI Studio가 파일 끝에 적은 예상 시간을 읽는다', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gcode-'));
    const gcodePath = path.join(dir, '3.gcode');
    try {
      // 앞부분이 64KB보다 길어도 끝의 시간 줄을 찾아야 한다.
      await fs.writeFile(
        gcodePath,
        'G1 X1\n'.repeat(30_000) +
          '; model printing time: 3h 37m 0s; total estimated time: 3h 40m 38s\n',
      );
      await expect(service.estimatedSeconds(gcodePath)).resolves.toBe(
        3 * 3600 + 40 * 60 + 38,
      );

      await fs.writeFile(gcodePath, 'G28\n');
      await expect(service.estimatedSeconds(gcodePath)).resolves.toBeNull();
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
