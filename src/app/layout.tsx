import type { Metadata, Viewport } from 'next';
import { Archivo } from 'next/font/google';
import './globals.css';

const archivo = Archivo({ subsets: ['latin'], axes: ['wdth'], variable: '--font-archivo' });

export const metadata: Metadata = {
  title: { default: 'Kyros: run your football club', template: '%s · Kyros' },
  description:
    'Batches, attendance, fees, turf and messages for football clubs and academies in India. Parents follow everything from their phone.',
};
export const viewport: Viewport = { themeColor: '#0b3b21' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={archivo.variable}>
      <body>{children}</body>
    </html>
  );
}
