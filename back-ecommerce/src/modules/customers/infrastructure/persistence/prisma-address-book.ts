import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../../../shared/infrastructure/prisma/prisma.service';
import { AddressBook } from '../../domain/address-book';
import { type AddressBookRepository } from '../../domain/repositories';

/** Libreta de direcciones (`customer_addresses`); archivar = `archived_at`, nunca se borra. */
@Injectable()
export class PrismaAddressBookRepository implements AddressBookRepository {
  constructor(private readonly prisma: PrismaService) {}

  async load(customerId: string): Promise<AddressBook> {
    const rows = await this.prisma.customerAddress.findMany({ where: { customerId, archivedAt: null } });
    return AddressBook.restore(
      customerId,
      rows.map((row) => ({
        id: row.id,
        label: row.label,
        recipientName: row.recipientName,
        phone: row.phone,
        ubigeoCode: row.ubigeoCode,
        addressLine1: row.addressLine1,
        addressLine2: row.addressLine2,
        reference: row.reference,
        latitude: row.latitude === null ? null : row.latitude.toNumber(),
        longitude: row.longitude === null ? null : row.longitude.toNumber(),
        isDefaultShipping: row.isDefaultShipping,
        isDefaultBilling: row.isDefaultBilling,
        createdAt: row.createdAt,
        archivedAt: row.archivedAt,
      })),
    );
  }

  async save(book: AddressBook): Promise<void> {
    await this.prisma.$transaction(
      book.changes.map(({ id, createdAt, ...address }) => {
        const data = {
          label: address.label,
          recipientName: address.recipientName,
          phone: address.phone,
          ubigeoCode: address.ubigeoCode,
          addressLine1: address.addressLine1,
          addressLine2: address.addressLine2,
          reference: address.reference,
          latitude: address.latitude,
          longitude: address.longitude,
          isDefaultShipping: address.isDefaultShipping,
          isDefaultBilling: address.isDefaultBilling,
          archivedAt: address.archivedAt,
        };
        return this.prisma.customerAddress.upsert({
          where: { id },
          create: { id, customerId: book.customerId, createdAt, ...data },
          update: data,
        });
      }),
    );
  }
}
