import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import {
  type CustomerData,
  type CustomerUpdateData,
  customerSchema,
  customerUpdateSchema,
} from './customer.schema.js';
import { type ListQuery, listQuerySchema, MAX_PER_PAGE } from './customers.query.js';
import { type Customer, CustomersService, type ListResult } from './customers.service.js';

const idSchema = z.coerce.number().int().positive().max(2_147_483_647);
const bulkDeleteSchema = z.strictObject({
  ids: z.array(idSchema).min(1).max(MAX_PER_PAGE),
});

/**
 * Hand-written admin CRUD for customers (WP0.2 golden path). Fase 1 replaces it with the
 * controller that `FilaModule` generates per resource. Protocol: docs/PLAN.md §4.
 */
@Controller('admin/customers')
export class CustomersController {
  constructor(private readonly customers: CustomersService) {}

  @Get()
  list(@Query({ schema: listQuerySchema }) query: ListQuery): Promise<ListResult<Customer>> {
    return this.customers.list(query);
  }

  @Get(':id')
  findOne(@Param('id', { schema: idSchema }) id: number): Promise<Customer> {
    return this.customers.findOne(id);
  }

  @Post()
  create(@Body({ schema: customerSchema }) data: CustomerData): Promise<Customer> {
    return this.customers.create(data);
  }

  @Post('bulk/delete')
  @HttpCode(HttpStatus.OK)
  bulkDelete(
    @Body({ schema: bulkDeleteSchema }) body: z.output<typeof bulkDeleteSchema>,
  ): Promise<{ count: number }> {
    return this.customers.removeMany(body.ids);
  }

  @Patch(':id')
  update(
    @Param('id', { schema: idSchema }) id: number,
    @Body({ schema: customerUpdateSchema }) data: CustomerUpdateData,
  ): Promise<Customer> {
    return this.customers.update(id, data);
  }

  /** 200 with the deleted record (Refine's `deleteOne` returns `{ data }`; handy for toasts). */
  @Delete(':id')
  remove(@Param('id', { schema: idSchema }) id: number): Promise<Customer> {
    return this.customers.remove(id);
  }
}
