"use client";

/** Shown in place of the app if a screen breaks, instead of a blank page. */
export default function AppError({ reset }: { error: Error; reset: () => void }) {
  return (
    <main className="min-h-screen grid place-items-center p-6">
      <div className="max-w-sm space-y-4">
        <h1 className="font-display text-[34px] leading-tight text-txt">Something broke on this screen.</h1>
        <p className="text-body text-dim">Nothing you saved is lost. Try the screen again, or go back to Home.</p>
        <div className="flex gap-2">
          <button className="btn btn-primary" onClick={reset}>Try again</button>
          <button className="btn" onClick={() => { window.location.href = "/"; }}>Go to Home</button>
        </div>
      </div>
    </main>
  );
}
