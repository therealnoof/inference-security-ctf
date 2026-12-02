// =============================================================================
// Theme Atmosphere — cinematic 2001 backdrops + twinkling starfield
// =============================================================================
// Renders the prototype's cinematic layers behind each screen:
//   mission     -> Discovery One backdrop
//   leaderboard -> banded Jupiter backdrop
//   login / register -> Discovery One in the foreground + Earth in the distance
//   admin       -> clean console, no artwork at all
//
// The layers are fixed, pointer-transparent, and their visibility is driven
// purely by CSS off body[data-screen] (see globals.css), so switching screens
// is a class change, not a re-render.
//
// Single theme: Monolith (grey/black). There is no variant switcher and no
// variant logic — the tokens in globals.css are Monolith unconditionally.
// =============================================================================

"use client";

import { useLayoutEffect, useMemo, useState } from "react";
import { usePathname } from "next/navigation";

export type CtfScreen = "mission" | "leaderboard" | "login" | "register" | "admin";

function screenForPath(pathname: string | null): CtfScreen {
  if (pathname === "/leaderboard") return "leaderboard";
  if (pathname === "/login") return "login";
  if (pathname === "/register") return "register";
  if (pathname === "/admin") return "admin";
  return "mission";
}

interface Star {
  id: number;
  left: string;
  top: string;
  size: number;
  duration: number;
  delay: number;
}

export function ThemeAtmosphere() {
  const pathname = usePathname();
  const screen = screenForPath(pathname);
  const [stars, setStars] = useState<Star[]>([]);

  // Apply the screen before paint so the right backdrop shows immediately.
  // Stars are generated client-side after mount so server/client markup
  // never diverges.
  useLayoutEffect(() => {
    document.body.dataset.screen = screen;
  }, [screen]);

  useLayoutEffect(() => {
    setStars(
      Array.from({ length: 110 }, (_, i) => ({
        id: i,
        left: `${(Math.random() * 100).toFixed(2)}%`,
        top: `${(Math.random() * 100).toFixed(2)}%`,
        size: Math.random() * 1.8 + 0.6,
        duration: Math.random() * 3 + 2.2,
        delay: Math.random() * 3,
      }))
    );
  }, []);

  // Admin stays a clean console: no artwork, no starfield.
  const art = useMemo(() => {
    if (screen === "admin") return null;
    return (
      <>
        <div className="cine-layer cine-earth" aria-hidden="true">
          <img src="/assets/bg-discovery-earth.webp" alt="" />
        </div>
        <div className="cine-layer cine-discovery" aria-hidden="true">
          <img src="/assets/bg-discovery.webp" alt="" />
        </div>
        <div className="cine-layer cine-jupiter" aria-hidden="true">
          <img src="/assets/bg-jupiter.webp" alt="" />
        </div>
        <div id="starfield" aria-hidden="true">
          {stars.map((star) => (
            <span
              key={star.id}
              className="star"
              style={{
                left: star.left,
                top: star.top,
                width: `${star.size}px`,
                height: `${star.size}px`,
                ["--d" as string]: `${star.duration.toFixed(1)}s`,
                ["--dl" as string]: `${star.delay.toFixed(1)}s`,
              }}
            />
          ))}
        </div>
      </>
    );
  }, [screen, stars]);

  return art;
}
