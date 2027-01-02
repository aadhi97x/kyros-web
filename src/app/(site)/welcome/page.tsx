import { signedIn } from '@/lib/pages';

export const metadata = { title: 'Welcome' };

export default async function WelcomePage() {
  const actor = await signedIn();
  return (
    <div className="mx-auto max-w-lg px-5 py-14">
      <h1 className="display text-3xl">Welcome, {actor.name.split(' ')[0]}</h1>
      <p className="mt-4">
        Your account is ready. Sign in on your phone with <strong>{actor.phone}</strong> and the password you just chose,
        then add your player and pick a package.
      </p>
      <div className="mt-6 flex flex-wrap gap-3">
        <a href="/app" className="btn">
          Go on in the browser
        </a>
        <a href="/kyros.apk" className="btn btn-quiet">
          Download for Android
        </a>
      </div>
    </div>
  );
}
