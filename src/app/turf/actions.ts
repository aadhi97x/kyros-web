'use server';

/** Everything the turf owner's pages can do. The services decide who may. */

import { act, list, number, on, paise, picture, rows, text, type FormResult } from '@/lib/web-action';
import { ApiError } from '@/lib/api/errors';
import { clockToMinute, istTime } from '@/lib/ist';
import { plural } from '@/lib/words';
import { weeklySlot } from '@/domain/club/manage';
import { confirmPayment, recordPayment, recordPaymentSchema, rejectPayment } from '@/domain/money/payments';
import * as venues from '@/domain/venue/service';

type Result = Promise<FormResult>;

const fields = (form: FormData) =>
  venues.venueSchema.parse({
    name: text(form, 'name'),
    description: text(form, 'description'),
    address: text(form, 'address'),
    city: text(form, 'city'),
    state: text(form, 'state'),
    pincode: text(form, 'pincode'),
    latitude: text(form, 'latitude') || 0,
    longitude: text(form, 'longitude') || 0,
    surface: text(form, 'surface'),
    sizeLabel: text(form, 'sizeLabel'),
    amenities: list(form, 'amenities'),
    hourlyRatePaise: paise(form, 'rate'),
    slotMinutes: text(form, 'slotMinutes'),
    autoConfirmBookings: on(form, 'autoConfirm'),
    cancellationHours: text(form, 'cancellationHours'),
    upiId: text(form, 'upiId'),
    upiName: text(form, 'upiName'),
    acceptsCash: on(form, 'acceptsCash'),
  });

/** The times of a booking or a block. Ending at midnight means the next day. */
function times(form: FormData): { startsAt: Date; endsAt: Date } {
  const [day, from, to] = [text(form, 'day'), text(form, 'from'), text(form, 'to')];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !from || !to) throw ApiError.badRequest('Choose the day and the times.');
  const end = clockToMinute(to);
  return { startsAt: istTime(day, clockToMinute(from)), endsAt: istTime(day, end === 0 ? 1440 : end) };
}

export async function createTurf(form: FormData): Result {
  return act(async (actor, context) => {
    const venue = await venues.createVenue(actor, fields(form), context);
    return { go: `/turf/${venue.id}/settings?new=1` };
  });
}

export async function saveTurf(venueId: string, form: FormData): Result {
  return act(async (actor, context) => {
    await venues.updateVenue(actor, venueId, fields(form), context);
  });
}

export async function addPhoto(venueId: string, form: FormData): Result {
  return act(async (actor) => {
    const photo = await picture(form, 'photo');
    if (!photo) throw ApiError.badRequest('Choose a picture.');
    await venues.addVenuePhoto(actor, venueId, photo);
    return 'Added.';
  });
}

export async function dropPhoto(venueId: string, photo: string): Result {
  return act((actor) => venues.removeVenuePhoto(actor, venueId, photo));
}

export async function saveHours(venueId: string, form: FormData): Result {
  return act((actor) =>
    venues.setOpeningHours(
      actor,
      venueId,
      // A day that closes at 11:59 pm is meant to run to midnight.
      rows(form, 'hours').map((row) => {
        const open = weeklySlot.parse(row);
        return { ...open, endMinute: open.endMinute === 1439 ? 1440 : open.endMinute };
      }),
    ),
  );
}

export async function setListed(venueId: string, listed: boolean): Result {
  return act(async (actor) => {
    await venues.setVenueListed(actor, venueId, listed);
    return listed ? 'Your turf is live. People can book it.' : 'Your turf is hidden. Bookings you have stay.';
  });
}

export async function writeBooking(venueId: string, form: FormData): Result {
  return act(async (actor, context) => {
    const booking = await venues.recordBooking(
      actor,
      venueId,
      {
        ...times(form),
        customerName: text(form, 'customerName') || 'Walk-in',
        customerPhone: text(form, 'customerPhone') || undefined,
        amountPaise: paise(form, 'amount'),
        note: text(form, 'note') || undefined,
      },
      context,
    );
    if (on(form, 'paid') && booking.amountPaise > 0) {
      await recordPayment(actor, recordPaymentSchema.parse({ bookingId: booking.id, method: 'CASH' }), context);
    }
    return 'Booked.';
  });
}

export async function closeTime(venueId: string, form: FormData): Result {
  return act(async (actor, context) => {
    const count = await venues.blockTime(
      actor,
      venueId,
      { ...times(form), reason: text(form, 'reason') || undefined, weeks: number(form, 'weeks') ?? 1 },
      context,
    );
    return count > 1 ? `Closed for ${plural(count, 'week')}.` : 'Closed.';
  });
}

export async function openTime(blockId: string, wholeSeries: boolean): Result {
  return act(async (actor) => {
    await venues.unblockTime(actor, blockId, wholeSeries);
    return 'Open again.';
  });
}

export async function accept(bookingId: string): Result {
  return act(async (actor) => {
    await venues.acceptBooking(actor, bookingId);
    return 'Accepted. They have been told.';
  });
}

export async function cancel(bookingId: string, form: FormData): Result {
  return act(async (actor, context) => {
    const { refundPaise } = await venues.cancelBooking(actor, bookingId, text(form, 'reason') || undefined, context);
    return refundPaise > 0 ? 'Cancelled. Send the refund from Payments.' : 'Cancelled.';
  });
}

export async function confirmMoney(paymentId: string, form: FormData): Result {
  return act(async (actor, context) => {
    await confirmPayment(
      actor,
      paymentId,
      { method: (text(form, 'method') || undefined) as 'UPI' | undefined, reference: text(form, 'reference') || undefined },
      context,
    );
    return 'Confirmed.';
  });
}

export async function refuseMoney(paymentId: string, form: FormData): Result {
  return act(async (actor, context) => {
    await rejectPayment(actor, paymentId, text(form, 'reason') || 'Ask the turf about it.', context);
    return 'They have been told it did not arrive.';
  });
}

export async function takeMoney(bookingId: string, form: FormData): Result {
  return act(async (actor, context) => {
    await recordPayment(
      actor,
      recordPaymentSchema.parse({ bookingId, method: text(form, 'method'), reference: text(form, 'reference') || undefined }),
      context,
    );
    return 'Payment recorded.';
  });
}
