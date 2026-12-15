import { Injectable } from '@nestjs/common';
import { type IsoDate } from '@commerce/peru';

import {
  type HolidayCalendar,
  type UbigeoArea,
  type UbigeoDirectory,
  type UbigeoPlace,
} from '../../application/geography';
import { PrismaService } from './prisma.service';

@Injectable()
export class PrismaUbigeoDirectory implements UbigeoDirectory {
  constructor(private readonly prisma: PrismaService) {}

  async find(code: string): Promise<UbigeoPlace | null> {
    if (!/^\d{6}$/.test(code)) return null;
    const row = await this.prisma.ubigeo.findFirst({ where: { code, isActive: true } });
    return row === null
      ? null
      : { code: row.code, department: row.department, province: row.province, district: row.district };
  }

  async departments(): Promise<UbigeoArea[]> {
    const rows = await this.prisma.ubigeo.findMany({
      where: { isActive: true },
      distinct: ['departmentCode'],
      select: { departmentCode: true, department: true },
      orderBy: { departmentCode: 'asc' },
    });
    return rows.map((row) => ({ code: row.departmentCode, name: row.department }));
  }

  async provinces(departmentCode: string): Promise<UbigeoArea[]> {
    const rows = await this.prisma.ubigeo.findMany({
      where: { isActive: true, departmentCode },
      distinct: ['provinceCode'],
      select: { provinceCode: true, province: true },
      orderBy: { provinceCode: 'asc' },
    });
    return rows.map((row) => ({ code: row.provinceCode, name: row.province }));
  }

  async districts(provinceCode: string): Promise<UbigeoArea[]> {
    const rows = await this.prisma.ubigeo.findMany({
      where: { isActive: true, provinceCode },
      select: { code: true, district: true },
      orderBy: { code: 'asc' },
    });
    return rows.map((row) => ({ code: row.code, name: row.district }));
  }
}

@Injectable()
export class PrismaHolidayCalendar implements HolidayCalendar {
  constructor(private readonly prisma: PrismaService) {}

  async between(from: IsoDate, to: IsoDate): Promise<ReadonlySet<IsoDate>> {
    const rows = await this.prisma.holiday.findMany({
      where: {
        isNational: true,
        date: { gte: new Date(`${from}T00:00:00Z`), lte: new Date(`${to}T00:00:00Z`) },
      },
      select: { date: true },
    });
    return new Set(rows.map((row) => row.date.toISOString().slice(0, 10)));
  }
}
