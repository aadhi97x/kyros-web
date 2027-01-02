'use client';

import Script from 'next/script';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { finishCheckout } from './actions';

interface Answer {
  razorpay_payment_id: string;
  razorpay_signature: string;
}
type Razorpay = new (options: object) => { open: () => void };

export function Checkout({ paymentId, linkKey, options }: { paymentId: string; linkKey: string; options: object }) {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [note, setNote] = useState('');

  const open = () => {
    const { Razorpay } = window as unknown as { Razorpay: Razorpay };
    new Razorpay({
      ...options,
      handler: async (answer: Answer) => {
        setNote('Checking your payment…');
        const ok = await finishCheckout(paymentId, linkKey, {
          paymentId: answer.razorpay_payment_id,
          signature: answer.razorpay_signature,
        }).catch(() => false);
        if (ok) router.refresh();
        else setNote('Your bank may have taken the money. It shows as paid here once the payment company confirms it.');
      },
    }).open();
  };

  return (
    <>
      <Script src="https://checkout.razorpay.com/v1/checkout.js" onReady={() => setReady(true)} onError={() => setNote('The payment page could not be loaded. Try again.')} />
      <button type="button" className="btn w-full" disabled={!ready} onClick={open}>
        {ready ? 'Pay now' : 'One moment…'}
      </button>
      {note && <p className="mt-4 text-sm">{note}</p>}
    </>
  );
}
