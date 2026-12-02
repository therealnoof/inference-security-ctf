// =============================================================================
// Variant Switcher — three 2001 theme variants
// =============================================================================
// A) Discovery One — deep space blue (the site's original look)
// B) HAL Red Alert — red-dominant, higher contrast
// C) Monolith — near-black minimal, grey/black (the DEFAULT on load)
//
// Switching sets body[data-variant] (the CSS in globals.css re-tokens the
// whole UI and re-tints the cinematic backdrops) and persists the choice in
// localStorage so it survives navigation and reloads. Design-only: no auth,
// game, or config state is touched.
// =============================================================================

"use client";

import { useEffect, useState } from "react";

export type ThemeVariant = "discovery" | "redalert" | "monolith";

const VARIANTS: { id: ThemeVariant; label: string; short: string; title: string }[] = [
  { id: "discovery", label: "A · Discovery One", short: "A", title: "Variant A — Discovery One" },
  { id: "redalert", label: "B · HAL Red Alert", short: "B", title: "Variant B — HAL Red Alert" },
  { id: "monolith", label: "C · Monolith", short: "C", title: "Variant C — Monolith" },
];

const STORAGE_KEY = "sg-theme-variant";

export function VariantSwitcher() {
  const [variant, setVariant] = useState<ThemeVariant>("monolith");

  // Sync with whatever the atmosphere applied (persisted choice or default).
  useEffect(() => {
    const current = document.body.dataset.variant;
    if (current === "discovery" || current === "redalert" || current === "monolith") {
      setVariant(current);
    }
  }, []);

  const apply = (v: ThemeVariant) => {
    document.body.dataset.variant = v;
    try {
      window.localStorage.setItem(STORAGE_KEY, v);
    } catch {
      // Private mode / blocked storage: the variant still applies this visit.
    }
    setVariant(v);
  };

  const active = VARIANTS.find((v) => v.id === variant) ?? VARIANTS[2];

  return (
    <div className="variants" role="group" aria-label="Theme variant">
      {VARIANTS.map((v) => (
        <button
          key={v.id}
          type="button"
          className={`swatch${variant === v.id ? " active" : ""}`}
          data-v={v.id}
          title={v.title}
          aria-label={`Theme variant ${v.short}: ${v.title}`}
          aria-pressed={variant === v.id}
          onClick={() => apply(v.id)}
        />
      ))}
      <span className="variant-name">{active.label}</span>
    </div>
  );
}
