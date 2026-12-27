import { BadRequestException, Injectable } from '@nestjs/common';
import { Printer } from '../entities/printer.entity';
import { PrinterPort } from '../domain/ports/printer.port';
import { BambuAdapter } from './adapters/bambu.adapter';
import { MoonrakerAdapter } from './adapters/moonraker.adapter';
import { OctoPrintAdapter } from './adapters/octoprint.adapter';
import { PrusaLinkAdapter } from './adapters/prusalink.adapter';
import { userPrinterHttp } from './safe-address';

/** 사용자가 등록한 프린터용. 내부망 주소 연결과 리다이렉트를 막는 클라이언트를 쓴다(기본 프린터는 env 주소라 제외). */
@Injectable()
export class PrinterAdapterFactory {
  create(printer: Printer): PrinterPort {
    switch (printer.type) {
      case 'moonraker':
        return new MoonrakerAdapter(
          printer.url,
          printer.apiKey,
          userPrinterHttp,
        );
      case 'octoprint':
        return new OctoPrintAdapter(
          printer.url,
          printer.apiKey ?? '',
          userPrinterHttp,
        );
      case 'bambu':
        return new BambuAdapter(
          printer.url,
          printer.serialNumber ?? '',
          printer.accessCode ?? '',
        );
      case 'prusalink':
        return new PrusaLinkAdapter(
          printer.url,
          printer.apiKey ?? '',
          userPrinterHttp,
        );
      default:
        throw new BadRequestException(
          `지원하지 않는 프린터 타입입니다: ${String(printer.type)}`,
        );
    }
  }
}
