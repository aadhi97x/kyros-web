import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { ApiError } from '@/lib/api/errors';
import { route } from '@/lib/api/handler';
import { linkIsValid } from '@/lib/files';

/** GET /api/v1/files/:fileId. The signed address is the permission. */
export const GET = route<{ fileId: string }>(async ({ request, params }) => {
  const query = request.nextUrl.searchParams;
  const until = Number(query.get('until'));
  if (!linkIsValid(params.fileId, until, query.get('key') ?? '')) {
    throw ApiError.forbidden('This link has run out.');
  }
  const file = await prisma.storedFile.findUnique({ where: { id: params.fileId } });
  if (!file) throw ApiError.notFound('Picture');
  return new NextResponse(file.bytes, {
    headers: {
      'Content-Type': file.contentType,
      'Content-Security-Policy': "default-src 'none'",
      'Cache-Control': `private, max-age=${Math.max(0, Math.floor((until - Date.now()) / 1000))}`,
    },
  });
});
