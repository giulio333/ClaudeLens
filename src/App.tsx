import { useEffect, useState } from 'react';
import { useDataChangedRefetch } from './hooks/useIPC';
import { hydratePrefs, onPrefsSaveError } from './hooks/prefsBackend';
import { ThemeProvider } from './hooks/ThemeProvider';
import ProjectOverview from './tabs/ProjectOverview';
import { ErrorBoundary } from './components/ErrorBoundary';
import { UpdateBanner } from './components/UpdateBanner';
import { WhatsNewDialog } from './components/WhatsNewDialog';

export default function App() {
  useDataChangedRefetch();
  const [prefsSaveError, setPrefsSaveError] = useState<string | null>(null);

  // Load persisted UI state (pinned projects/sessions, tags, theme) from disk
  // into localStorage once at startup, and migrate any localStorage-only data
  // from older builds. See hooks/prefsBackend.ts.
  useEffect(() => {
    const unsubscribe = onPrefsSaveError(setPrefsSaveError);
    void hydratePrefs();
    return unsubscribe;
  }, []);

  return (
    <ThemeProvider>
      <div
        className="flex flex-col h-screen"
        style={{ background: 'var(--cl-paper)', color: 'var(--cl-ink)' }}
      >
        {/* Global SVG filter registry — referenced by liquid-glass surfaces via
          backdrop-filter: url(#cl-liquid-lens). The convex displacement map
          simulates light refraction through a glass droplet. */}
        <svg
          aria-hidden="true"
          style={{ position: 'absolute', width: 0, height: 0, pointerEvents: 'none' }}
        >
          <defs>
            <filter
              id="cl-liquid-lens"
              x="-20%"
              y="-20%"
              width="140%"
              height="140%"
              colorInterpolationFilters="sRGB"
            >
              {/* a soft turbulence acts as the "shape" of the droplet surface */}
              <feTurbulence
                type="fractalNoise"
                baseFrequency="0.012 0.018"
                numOctaves="2"
                seed="7"
                result="noise"
              />
              <feGaussianBlur in="noise" stdDeviation="4" result="softNoise" />
              {/* displace SourceGraphic (the backdrop) using softened noise as a
                vector field — R/G channels drive X/Y offset */}
              <feDisplacementMap
                in="SourceGraphic"
                in2="softNoise"
                scale="22"
                xChannelSelector="R"
                yChannelSelector="G"
              />
            </filter>
            {/* Two lenses, two scales. The droplet above is tuned for a ~30px
                control (`.cl-btn`): tight noise, high displacement, one visible
                bulge per button. Tiled across the ~600px control pill it reads
                as grain, not as glass. This one halves the frequency and the
                scale and softens the map twice as hard, so a bar gets ONE slow
                warp across its whole run — the way a thick, slightly uneven
                slab bends what lies under it. */}
            <filter
              id="cl-liquid-bar"
              x="-10%"
              y="-40%"
              width="120%"
              height="180%"
              colorInterpolationFilters="sRGB"
            >
              <feTurbulence
                type="fractalNoise"
                baseFrequency="0.004 0.009"
                numOctaves="2"
                seed="11"
                result="noise"
              />
              <feGaussianBlur in="noise" stdDeviation="7" result="softNoise" />
              <feDisplacementMap
                in="SourceGraphic"
                in2="softNoise"
                scale="12"
                xChannelSelector="R"
                yChannelSelector="G"
              />
            </filter>
          </defs>
        </svg>

        <main className="flex-1 overflow-hidden">
          <ErrorBoundary>
            <ProjectOverview />
          </ErrorBoundary>
        </main>

        {prefsSaveError && (
          <div className="flex shrink-0 items-center gap-3 border-t border-[var(--cl-line)] bg-[var(--cl-paper-2)] px-4 py-2 text-sm">
            <p className="min-w-0 flex-1 break-words" role="alert">
              <strong>Could not save your preferences.</strong> {prefsSaveError}
            </p>
            <button type="button" className="cl-btn-ghost" onClick={() => setPrefsSaveError(null)}>
              Dismiss
            </button>
          </div>
        )}

        {/* Passive "new release on GitHub" notice — bottom-left, per-version skip. */}
        <UpdateBanner />
        {/* "What's new" — centered, shown once per app version. */}
        <WhatsNewDialog />
      </div>
    </ThemeProvider>
  );
}
