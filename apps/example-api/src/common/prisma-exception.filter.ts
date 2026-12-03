import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { Prisma } from '../generated/prisma/client.js';
import { type ErrorBody, FORM_ERROR_KEY } from './errors.js';

/**
 * Unique constraint name → fields. With driver adapters Prisma 7 no longer reports `meta.target`
 * on P2002, only the constraint name (spike S1 §5). Hand-written for WP0.2; Fase 1 generates it
 * from the schema (`@unique` → `{Table}_{columns}_key`).
 */
const UNIQUE_CONSTRAINTS: Record<string, string[]> = {
  User_email_key: ['email'],
  Customer_email_key: ['email'],
  Product_sku_key: ['sku'],
  Order_reference_key: ['reference'],
};

interface DriverAdapterMeta {
  modelName?: string;
  driverAdapterError?: { cause?: { constraint?: { index?: string } } };
}

/**
 * Maps Prisma errors to the admin error format. Prisma's own messages are never sent to the client:
 * they can include the query, the schema or server source excerpts.
 */
@Catch(Prisma.PrismaClientKnownRequestError, Prisma.PrismaClientValidationError)
export class PrismaExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(PrismaExceptionFilter.name);

  constructor(private readonly adapterHost: HttpAdapterHost) {}

  catch(
    exception: Prisma.PrismaClientKnownRequestError | Prisma.PrismaClientValidationError,
    host: ArgumentsHost,
  ): void {
    const body = this.toBody(exception);
    if (body.statusCode >= 500) this.logger.error(exception.message, exception.stack);
    const response: unknown = host.switchToHttp().getResponse();
    this.adapterHost.httpAdapter.reply(response, body, body.statusCode);
  }

  private toBody(
    exception: Prisma.PrismaClientKnownRequestError | Prisma.PrismaClientValidationError,
  ): ErrorBody {
    if (exception instanceof Prisma.PrismaClientValidationError) {
      return { statusCode: HttpStatus.INTERNAL_SERVER_ERROR, message: 'Internal server error' };
    }
    const meta = (exception.meta ?? {}) as DriverAdapterMeta;
    switch (exception.code) {
      case 'P2002': {
        const constraint = meta.driverAdapterError?.cause?.constraint?.index;
        const fields = (constraint && UNIQUE_CONSTRAINTS[constraint]) || [FORM_ERROR_KEY];
        return {
          statusCode: HttpStatus.UNPROCESSABLE_ENTITY,
          message: 'Validation failed',
          errors: Object.fromEntries(fields.map((field) => [field, ['Has already been taken']])),
        };
      }
      case 'P2025':
        return {
          statusCode: HttpStatus.NOT_FOUND,
          message: `${meta.modelName ?? 'Record'} not found`,
        };
      case 'P2003':
        return {
          statusCode: HttpStatus.CONFLICT,
          message:
            'The record is referenced by other records (e.g. orders) and cannot be deleted or changed',
        };
      default:
        return { statusCode: HttpStatus.INTERNAL_SERVER_ERROR, message: 'Internal server error' };
    }
  }
}
