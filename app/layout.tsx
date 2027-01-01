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
      <body>
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[100] focus:rounded-md focus:bg-background focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-foreground focus:shadow-md focus:ring-2 focus:ring-ring focus:outline-none"
        >
          跳至主要内容
        </a>
        {children}
      </body>
    </html>
  );
}
