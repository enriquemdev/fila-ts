import { Injectable, NotFoundException } from '@nestjs/common';
import type { ErrorBody } from '../common/errors.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { CustomerData, CustomerUpdateData } from './customer.schema.js';
import { compileCustomerListQuery, type ListQuery } from './customers.query.js';

/** Columns returned by the API (explicit, so new columns are never exposed by accident). */
const customerSelect = {
  id: true,
  name: true,
  email: true,
  phone: true,
  createdAt: true,
  updatedAt: true,
} as const;

export interface Customer {
  id: number;
  name: string;
  email: string;
  phone: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ListResult<T> {
  data: T[];
  total: number;
}

@Injectable()
export class CustomersService {
  constructor(private readonly prisma: PrismaService) {}

  async list(query: ListQuery): Promise<ListResult<Customer>> {
    const { where, orderBy, skip, take } = compileCustomerListQuery(query);
    const [data, total] = await this.prisma.$transaction([
      this.prisma.customer.findMany({ where, orderBy, skip, take, select: customerSelect }),
      this.prisma.customer.count({ where }),
    ]);
    return { data, total };
  }

  async findOne(id: number): Promise<Customer> {
    const customer = await this.prisma.customer.findUnique({
      where: { id },
      select: customerSelect,
    });
    if (!customer) {
      throw new NotFoundException({
        statusCode: 404,
        message: `Customer ${id} not found`,
      } satisfies ErrorBody);
    }
    return customer;
  }

  create(data: CustomerData): Promise<Customer> {
    return this.prisma.customer.create({ data, select: customerSelect });
  }

  /** Missing id → Prisma P2025 → 404; duplicate email → P2002 → 422 (PrismaExceptionFilter). */
  update(id: number, data: CustomerUpdateData): Promise<Customer> {
    return this.prisma.customer.update({ where: { id }, data, select: customerSelect });
  }

  /** Missing id → 404; customer with orders → P2003 → 409. */
  remove(id: number): Promise<Customer> {
    return this.prisma.customer.delete({ where: { id }, select: customerSelect });
  }

  /**
   * Deletes the given ids in one statement (all or nothing: if any customer still has orders the
   * whole batch fails with 409). Ids that do not exist are ignored.
   */
  async removeMany(ids: number[]): Promise<{ count: number }> {
    const { count } = await this.prisma.customer.deleteMany({ where: { id: { in: ids } } });
    return { count };
  }
}
