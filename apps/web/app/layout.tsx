import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Analytics Portal — Tasty Coffee",
  description: "Ежедневная аналитика цен, наличия и отзывов товаров интернет-магазина.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="ru">
      <body className="min-h-screen bg-background text-foreground antialiased">{children}</body>
    </html>
  );
}
