/**
 * Pictures. Stored in the database and served by `/api/v1/files/:id`.
 *
 * A column such as `photoUrl` holds `file:<id>`. What leaves the server is a
 * link that works for a day: pictures of players must not be open to anyone
 * who finds or keeps an address.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FileKind } from '@prisma/client';
import { prisma } from './db';
import { env } from './env';
import { ApiError } from './api/errors';

export const MAX_FILE_BYTES = 1_500_000;
const PREFIX = 'file:';
const LINK_HOURS = 24;

const sign = (id: string, until: number) =>
  createHmac('sha256', env().JWT_SECRET).update(`file:${id}:${until}`).digest('base64url').slice(0, 32);

/** The address to send to a client for a stored column value. */
export function fileUrl(value: string): string;
export function fileUrl(value: string | null): string | null;
export function fileUrl(value: string | null): string | null {
  if (!value?.startsWith(PREFIX)) return value;
  const id = value.slice(PREFIX.length);
  // Rounded up, so the same picture keeps one address for a while and is cached.
  const step = LINK_HOURS * 3_600_000;
  const until = Math.ceil(Date.now() / step) * step + step;
  return `${env().APP_URL.replace(/\/$/, '')}/api/v1/files/${id}?until=${until}&key=${sign(id, until)}`;
}

export function linkIsValid(id: string, until: number, key: string): boolean {
  if (!Number.isFinite(until) || until < Date.now()) return false;
  const expected = Buffer.from(sign(id, until));
  const given = Buffer.from(key);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** Goes by the bytes, not by what the sender calls them. */
function imageType(bytes: Uint8Array): string | null {
  const at = (offset: number, text: string) =>
    Buffer.from(bytes.subarray(offset, offset + text.length)).toString('latin1') === text;
  if (at(0, '\xff\xd8\xff')) return 'image/jpeg';
  if (at(0, '\x89PNG\r\n\x1a\n')) return 'image/png';
  if (at(0, 'RIFF') && at(8, 'WEBP')) return 'image/webp';
  return null;
}

/** Saves a picture and returns the value to put in a column. */
export async function storeImage(
  ownerAccountId: string,
  kind: FileKind,
  bytes: Uint8Array<ArrayBuffer>,
): Promise<string> {
  if (bytes.byteLength === 0) throw ApiError.badRequest('Choose a picture.');
  if (bytes.byteLength > MAX_FILE_BYTES) {
    throw ApiError.badRequest('That picture is too large. Use one under 1.5 MB.');
  }
  const contentType = imageType(bytes);
  if (!contentType) throw ApiError.badRequest('Use a JPG, PNG or WebP picture.');
  const { id } = await prisma.storedFile.create({
    data: { ownerAccountId, kind, contentType, bytes },
    select: { id: true },
  });
  return PREFIX + id;
}

/** Checks that a value sent by a client is a picture they uploaded themselves. */
export async function assertOwnFile(accountId: string, value: string, kind: FileKind): Promise<void> {
  const file = value.startsWith(PREFIX)
    ? await prisma.storedFile.findFirst({
        where: { id: value.slice(PREFIX.length), ownerAccountId: accountId, kind },
        select: { id: true },
      })
    : null;
  if (!file) throw ApiError.badRequest('Upload the picture first.');
}

export async function deleteStored(value: string | null): Promise<void> {
  if (value?.startsWith(PREFIX)) {
    await prisma.storedFile.deleteMany({ where: { id: value.slice(PREFIX.length) } });
  }
}
