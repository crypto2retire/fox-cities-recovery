import type { Metadata } from "next";
import Link from "next/link";
import { Inter } from "next/font/google";
import "./globals.css";
import {siteBrand} from "@/lib/site-brand";
import AssistantWidget from "@/components/AssistantWidget";

const inter = Inter({ subsets: ["latin"], display: "swap", variable: "--font-inter" });

export const metadata: Metadata = {
  title: `${siteBrand.name} | Find local service companies`,
  description: 'Find local service companies, choose who receives your request, and manage your work in one place.',
  ...(siteBrand.origin ? {metadataBase:new URL(siteBrand.origin)} : {}),
  ...(siteBrand.developmentLabel ? {robots:{index:false,follow:false}} : {}),
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={inter.variable}>
      <body>
        {/* Header */}
        <header className="bg-white/90 backdrop-blur-md border-b border-gray-200/70 sticky top-0 z-50">
          <nav className="max-w-6xl mx-auto px-4 h-16 flex items-center justify-between">
            <Link href="/" className="flex items-center gap-2.5">
              <span className="grid place-items-center w-9 h-9 rounded-xl bg-navy-900 text-white text-lg shadow-sm">🏠</span>
              <span className="font-extrabold text-lg tracking-tight text-ink">
                {siteBrand.name}
              </span>
            </Link>

            <div className="hidden md:flex items-center gap-1 text-sm font-medium text-muted">
              <Link href="/" className="px-3 py-2 rounded-full hover:bg-surface hover:text-ink transition-colors">Home</Link>
              <Link href="/contractors" className="px-3 py-2 rounded-full hover:bg-surface hover:text-ink transition-colors">Contractors</Link>
              <Link href="/resources" className="px-3 py-2 rounded-full hover:bg-surface hover:text-ink transition-colors">Resources</Link>
            </div>

            <div className="flex items-center gap-2">
              <Link href="/account" className="hidden sm:inline-flex text-sm font-semibold text-ink px-4 py-2 rounded-full hover:bg-surface transition-colors">
                My Account
              </Link>
              <Link href="/contractors" className="btn-primary !px-4 !py-2 text-sm">
                Find Help
              </Link>
            </div>
          </nav>
        </header>

        <main className="min-h-screen">{children}</main>
        <AssistantWidget />

        {/* Footer */}
        <footer className="bg-navy-950 text-gray-400">
          <div className="max-w-6xl mx-auto px-4 py-16 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-10">
            <div className="lg:col-span-2">
              <Link href="/" className="flex items-center gap-2.5 mb-4">
                <span className="grid place-items-center w-9 h-9 rounded-xl bg-white/10 text-white text-lg">🏠</span>
                <span className="font-extrabold text-lg text-white">{siteBrand.name}</span>
              </Link>
              <p className="text-sm leading-relaxed max-w-sm">
                Find local service companies, compare the information available, and choose who receives your request.
              </p>
            </div>
            <div>
              <h4 className="text-white font-bold mb-4 text-sm uppercase tracking-wider">Explore</h4>
              <ul className="space-y-3 text-sm">
                <li><Link href="/contractors" className="hover:text-white transition-colors">Find Local Contractors</Link></li>
                <li><Link href="/resources" className="hover:text-white transition-colors">Disaster Resources</Link></li>
                <li><Link href="/recovery/wi/fox-cities/menasha-ef3-2026-07-27" className="hover:text-white transition-colors">Menasha Recovery Hub</Link></li>
                <li><Link href="/sponsor" className="hover:text-white transition-colors">Sponsor / Advertise</Link></li>
              </ul>
            </div>
            <div>
              <h4 className="text-white font-bold mb-4 text-sm uppercase tracking-wider">Trust</h4>
              <ul className="space-y-3 text-sm">
                <li><Link href="/privacy" className="hover:text-white transition-colors">Privacy Policy</Link></li>
                <li className="flex items-start gap-2">
                  <span className="text-green-400 mt-0.5">✓</span>
                  <span>We never sell your data.</span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="text-green-400 mt-0.5">✓</span>
                  <span>Listings are always free &amp; equal — no paid rankings.</span>
                </li>
              </ul>
            </div>
          </div>
          <div className="border-t border-white/10">
            <div className="max-w-6xl mx-auto px-4 py-6 text-center text-xs text-gray-500">
              <p>{siteBrand.name} — Local help for the work you need done.</p>
              <p className="mt-2">
                This is a free community resource, not a government website. Verify contractors and get multiple quotes before you hire.
              </p>
            </div>
          </div>
        </footer>
      </body>
    </html>
  );
}
