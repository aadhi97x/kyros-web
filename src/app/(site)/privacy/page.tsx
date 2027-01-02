import { ContactKyros, Prose } from '@/components/prose';
import { CONSENT_SCOPE_DEFINITIONS } from '@/domain/consent/scopes';

export const metadata = { title: 'Privacy' };
export const dynamic = 'force-dynamic';

export default function PrivacyPage() {
  return (
    <Prose title="Privacy">
      <p>
        Your club decides what it needs to know about its players. Kyros keeps that information for the club and uses it
        for nothing else. We do not sell data, show advertising, or build profiles of children.
      </p>
      <h2>Your account</h2>
      <p>
        We keep your name, mobile number, email if you add one, and your bookings, payments and messages. The club sees
        your name and number so that it can reach you.
      </p>
      <h2>Children</h2>
      <p>
        A child has no login. A parent agrees to each use separately, after their ID has been checked, and can take any
        of it back at any time in the app, under the player’s consent.
      </p>
      <ul>
        {CONSENT_SCOPE_DEFINITIONS.map((scope) => (
          <li key={scope.scope}>
            <strong>{scope.label}</strong> ({scope.required ? 'needed to train' : 'your choice'}). {scope.dataCollected.join(', ')}.{' '}
            {scope.retention}
          </li>
        ))}
      </ul>
      <p>Kyros does not use face recognition or any other biometrics.</p>
      <h2>Payments</h2>
      <p>
        When you pay a club or turf by UPI or cash, we keep the amount, the date and the reference. Card details, where
        online payment is offered, go to the payment company and never reach us.
      </p>
      <h2>Your position</h2>
      <p>Used only while you look for clubs nearby, and when a coach checks in at the ground. We do not follow anyone.</p>
      <h2>Leaving</h2>
      <p>
        You can delete your account in the app. Your memberships end, and a week later your and your players’ details are
        erased. Payment and consent records stay, without names, for as long as the law asks.
      </p>
      <h2>Questions and complaints</h2>
      <p>
        Write to us <ContactKyros />. You may also complain to the Data Protection Board of India.
      </p>
    </Prose>
  );
}
