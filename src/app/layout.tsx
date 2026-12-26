import type { Metadata, Viewport } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'AI Live Translator — Dịch & Lồng Tiếng Phim PiP',
  description:
    'Dịch AI miễn phí, Phụ đề nổi Picture-in-Picture & Lồng tiếng phim trực tiếp trên điện thoại Android và iPhone.',
  manifest: './manifest.json',
  icons: {
    icon: './icon.svg',
    apple: './icon.svg',
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: 'AI Dịch Phim',
  },
};

export const viewport: Viewport = {
  themeColor: '#000000',
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="vi">
      <body className="bg-black text-white antialiased">{children}</body>
    </html>
  );
}
