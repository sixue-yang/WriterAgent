import type { Metadata } from 'next';
import './globals.css';
import { ConfirmProvider } from '@/components/ui/confirm-dialog';
import { ToastProvider } from '@/components/ui/toast';

export const metadata: Metadata = {
  title: 'WriterAgent · 小说共创工作台',
  description: '面向中文长篇网文的渐进式 AI 共创工作台'
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN" data-scroll-behavior="smooth">
      <body className="bg-[#FBF9F5] text-[#1C1917]">
        <ToastProvider>
          <ConfirmProvider>{children}</ConfirmProvider>
        </ToastProvider>
      </body>
    </html>
  );
}
