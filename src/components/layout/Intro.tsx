"use client";

import { useEffect, useRef, useState } from "react";
import { INTRO_KEY as KEY } from "@/lib/boot-scripts";

const DURATION = 3400; // ms until the curtains finish opening

/**
 * Opening sequence shown once per browser session: a warm glow, the RT
 * mark resolving from soft focus with a light sweep, the seal rings
 * turning into place, the name letter by letter, then two curtains
 * parting to reveal the page. Click / Esc skips it; reduced-motion users
 * never see it. Every animation is transform/opacity only (see globals.css)
 * so it stays smooth while the page loads underneath.
 *
 * The markup is server-rendered so it covers the first paint. The inline
 * script in the layout (introBootScript) marks <html data-intro="seen">
 * before the overlay is parsed when it has already played, so returning
 * visitors never get a flash.
 */
export function Intro({ tagline }: { tagline: string }) {
  const [gone, setGone] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const html = document.documentElement;
    if (html.dataset.intro === "seen") return; // hidden by CSS already
    try {
      sessionStorage.setItem(KEY, "1");
    } catch {
      /* storage blocked — intro will simply replay next time */
    }
    const finish = () => {
      html.dataset.intro = "seen";
      setGone(true);
    };
    const t = window.setTimeout(finish, DURATION);
    const skip = () => {
      window.clearTimeout(t);
      ref.current?.classList.add("intro-skip");
      window.setTimeout(finish, 750);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && skip();
    const el = ref.current;
    el?.addEventListener("click", skip);
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(t);
      el?.removeEventListener("click", skip);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  if (gone) return null;
  const letters = "RED THEORY".split("");

  return (
    <div ref={ref} className="intro" aria-hidden role="presentation">
      <div className="intro-curtain intro-curtain-top" />
      <div className="intro-curtain intro-curtain-bottom" />
      <div className="intro-stage">
        <div className="intro-glow" />
        <span className="intro-line intro-line-start" />
        <span className="intro-line intro-line-end" />
        <div className="intro-crest-wrap">
          {/* Static rings in their own layers; CSS only fades, scales and turns them. */}
          <div className="intro-ring intro-ring-outer">
            <svg viewBox="0 0 200 200" aria-hidden>
              <defs>
                <linearGradient id="intro-gold" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0%" stopColor="#f6e7c1" />
                  <stop offset="50%" stopColor="#c9a96a" />
                  <stop offset="100%" stopColor="#8a6d3b" stopOpacity="0.2" />
                </linearGradient>
              </defs>
              <circle cx="100" cy="100" r="97" fill="none" stroke="url(#intro-gold)" strokeWidth="0.7" />
            </svg>
          </div>
          <div className="intro-ring intro-ring-inner">
            <svg viewBox="0 0 200 200" aria-hidden>
              <circle cx="100" cy="100" r="90" fill="none" stroke="#c9a96a" strokeWidth="0.4" strokeDasharray="0.6 3.2" />
            </svg>
          </div>
          <span className="intro-mark-halo" />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="intro-mark intro-mark-soft" src="/brand/redtheory-mark.svg" alt="" width={256} height={216} fetchPriority="high" />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="intro-mark intro-mark-sharp" src="/brand/redtheory-mark.svg" alt="" width={256} height={216} fetchPriority="high" />
          <span className="intro-sheen" />
        </div>
        <p className="intro-name" dir="ltr">
          {letters.map((c, i) => (
            <span key={i} style={{ animationDelay: `${1250 + i * 85}ms` }}>{c === " " ? "\u00a0" : c}</span>
          ))}
        </p>
        <p className="intro-tagline">{tagline}</p>
      </div>
    </div>
  );
}

