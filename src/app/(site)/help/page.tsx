import Link from 'next/link';
import { ContactKyros, Prose } from '@/components/prose';

export const metadata = { title: 'Help' };
export const dynamic = 'force-dynamic';

export default function HelpPage() {
  return (
    <Prose title="Help">
      <h2 id="password">I forgot my password</h2>
      <p>
        Contact Kyros <ContactKyros />. After checking who you are, we send you a link to choose a new one. Nobody at
        the club or at Kyros can see your password.
      </p>
      <h2>My club sent me a link</h2>
      <p>Open it, choose a password, and sign in with your mobile number. The link works for two weeks.</p>
      <h2>How do I get the app?</h2>
      <p>
        On Android,{' '}
        <a className="link" href="/kyros.apk">
          download it here
        </a>
        . On an iPhone or a computer, <a className="link" href="/app">open it in the browser</a>. On an iPhone, press
        Share and then Add to Home Screen to keep it with your other apps.
      </p>
      <h2>I paid by UPI and it still says waiting</h2>
      <p>The club or turf checks its account and confirms the payment. Add the UPI reference when you pay so they find it quickly.</p>
      <h2>Why does the club need to see my ID?</h2>
      <p>
        The law asks for a parent’s verified agreement before a club keeps a child’s details. Somebody at the club looks
        at your ID and types the code from your phone. No copy or number is kept.
      </p>
      <h2>I run a club or a turf</h2>
      <p>
        <Link className="link" href="/signup?for=club">Set up your club</Link> or{' '}
        <Link className="link" href="/signup?for=turf">list your turf</Link>. For anything else, contact us <ContactKyros />.
      </p>
    </Prose>
  );
}
