import { created, ok } from '@/lib/api/response';
import { authedRoute, parseBody } from '@/lib/api/handler';
import { auditContextFrom } from '@/lib/audit';
import { bookingSchema, holdSlot, myBookings } from '@/domain/venue/service';

export const GET = authedRoute(async ({ actor }) => ok(await myBookings(actor.accountId)));

/** POST: keeps the slot for a few minutes while the person pays. */
export const POST = authedRoute(async ({ request, actor }) => {
  const booking = await holdSlot(
    actor,
    await parseBody(request, bookingSchema),
    auditContextFrom(request),
  );
  return created({
    id: booking.id,
    amountPaise: booking.amountPaise,
    holdExpiresAt: booking.holdExpiresAt,
  });
});
