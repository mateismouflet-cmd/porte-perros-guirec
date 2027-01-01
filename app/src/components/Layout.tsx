import type { ReactNode } from 'react';
import Navbar from './Navbar';
import Footer from './Footer';
import BandeauConstruction from './BandeauConstruction';

interface LayoutProps {
  children: ReactNode;
  lastUpdated?: Date | null;
}

export default function Layout({ children, lastUpdated }: LayoutProps) {
  return (
    <div className="min-h-[100dvh] flex flex-col gradient-hero">
      <Navbar lastUpdated={lastUpdated} />
      <div className="pt-16">
        <BandeauConstruction />
      </div>
      <main className="flex-1 pt-4 pb-8 px-4 sm:px-6">
        <div className="mx-auto max-w-7xl">
          {children}
        </div>
      </main>
      <Footer />
    </div>
  );
}
