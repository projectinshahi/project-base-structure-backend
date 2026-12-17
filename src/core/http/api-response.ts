import type { Response } from 'express';
import type { ErrorCode, ErrorDetail } from './app-error.js';

/** Standard envelopes — the contract shared with the frontend (README → API conventions). */
export interface SuccessBody<T> {
  success: true;
  data: T;
}
export interface PaginationMeta {
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
}
export interface PaginatedBody<T> extends SuccessBody<T[]> {
  meta: PaginationMeta;
}
export interface ErrorBody {
  success: false;
  error: { code: ErrorCode; message: string; details?: ErrorDetail[] };
  requestId?: string;
}

export function sendOk(res: Response, data: unknown, status = 200) {
  return res.status(status).json({ success: true, data } satisfies SuccessBody<unknown>);
}

export function sendCreated(res: Response, data: unknown) {
  return sendOk(res, data, 201);
}

export function sendNoContent(res: Response) {
  return res.status(204).end();
}

export function paginationMeta(page: number, pageSize: number, totalItems: number): PaginationMeta {
  return { page, pageSize, totalItems, totalPages: Math.ceil(totalItems / pageSize) };
}

export function sendPaginated(res: Response, items: unknown[], meta: PaginationMeta) {
  return res
    .status(200)
    .json({ success: true, data: items, meta } satisfies PaginatedBody<unknown>);
}
