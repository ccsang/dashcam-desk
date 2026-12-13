import type { Metadata } from 'next';

import './globals.css';

export const metadata: Metadata = {
  title: '证据台 · 行车记录仪素材助手',
  description: '本地优先的行车记录仪交通违法举报素材整理工具',
  icons: { icon: { url: '/favicon.png', type: 'image/png' } },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
