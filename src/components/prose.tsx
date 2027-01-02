import { env } from '@/lib/env';

export const Prose = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <article className="mx-auto max-w-2xl px-5 py-12 [&_h2]:mt-8 [&_h2]:scroll-mt-6 [&_h2]:text-xl [&_h2]:font-bold [&_li]:mt-1 [&_p]:mt-3 [&_ul]:mt-3 [&_ul]:list-disc [&_ul]:pl-5">
    <h1 className="display text-4xl">{title}</h1>
    {children}
  </article>
);

export function ContactKyros() {
  const { SUPPORT_EMAIL, SUPPORT_PHONE } = env();
  if (!SUPPORT_EMAIL && !SUPPORT_PHONE) return <>through your club</>;
  return (
    <>
      at{' '}
      {SUPPORT_EMAIL && (
        <a className="link" href={`mailto:${SUPPORT_EMAIL}`}>
          {SUPPORT_EMAIL}
        </a>
      )}
      {SUPPORT_EMAIL && SUPPORT_PHONE && ' or '}
      {SUPPORT_PHONE && (
        <a className="link" href={`tel:${SUPPORT_PHONE}`}>
          {SUPPORT_PHONE}
        </a>
      )}
    </>
  );
}
