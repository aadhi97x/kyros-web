import { ContactKyros, Prose } from '@/components/prose';

export const metadata = { title: 'Terms' };
export const dynamic = 'force-dynamic';

export default function TermsPage() {
  return (
    <Prose title="Terms">
      <p>Kyros connects players and parents with football clubs and turfs. Using it means you accept these terms.</p>
      <h2>Your account</h2>
      <p>Give your own name and number, keep your password to yourself, and add only players you are or are the parent or guardian of.</p>
      <h2>Clubs and turfs</h2>
      <p>
        The club or turf provides the training or the ground, sets its fees, and decides its rules on pauses, refunds and
        cancellations. You see those rules before you pay. Your agreement about training or a booking is with them.
      </p>
      <h2>Paying</h2>
      <p>A payment counts once the club, the turf or the payment company has confirmed it. Refunds are sent by whoever received the money.</p>
      <h2>If you run a club or turf</h2>
      <p>
        Keep your prices, times and places right, use what you learn about families only to run your club, and remove
        coaches who have left. Kyros may take down a listing that misleads people or puts players at risk.
      </p>
      <h2>Messages and reviews</h2>
      <p>Be civil. Staff can remove messages from a batch’s group. Reviews are for people who have been there.</p>
      <h2>Contact</h2>
      <p>
        Reach us <ContactKyros />.
      </p>
    </Prose>
  );
}
