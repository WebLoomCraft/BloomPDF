import { useEffect, useState } from "react";
import { SessionProvider, useSession } from "./state/session";
import { Home, Workspace } from "./views";
import { HistoryPage } from "./views/History";
import { PrivacyLedger, TopBar } from "./components/Shell";
import { Modal, Notice } from "./components/primitives";
import { NAV_EVENT, isNavTarget } from "./components/Files";
import { installPrivacyKernel } from "./lib/privacy";
import { ensurePdfWorker } from "./lib/pdfjs";
import type { ToolId } from "./tools/registry";

let kernelInstalled = false;

type View = "home" | "history" | ToolId;

function Shell() {
  const { purgedBy, dirty, wipe } = useSession();
  const [view, setView] = useState<View>("home");
  const [ledgerOpen, setLedgerOpen] = useState(false);
  const [confirmWipe, setConfirmWipe] = useState(false);

  useEffect(() => {
    const onNav = (e: Event) => {
      const to = (e as CustomEvent<unknown>).detail;
      if (!isNavTarget(to)) return;
      setView(to);
      window.scrollTo({ top: 0 });
    };
    window.addEventListener(NAV_EVENT, onNav);
    return () => window.removeEventListener(NAV_EVENT, onNav);
  }, []);

  const doWipe = () => {
    setConfirmWipe(false);
    setView("home");
    wipe("Operator requested wipe");
  };

  return (
    <div className="min-h-screen">
      <TopBar
        view={view === "history" ? "history" : "home"}
        onNavigate={(v) => {
          setView(v);
          window.scrollTo({ top: 0 });
        }}
        onShowLedger={() => setLedgerOpen(true)}
        onWipe={() => (dirty ? setConfirmWipe(true) : wipe("Manual wipe"))}
      />

      {view === "home" ? (
        <Home onOpenTool={(id) => setView(id)} />
      ) : view === "history" ? (
        <HistoryPage onBack={() => setView("home")} />
      ) : (
        <Workspace toolId={view} onBack={() => setView("home")} />
      )}

      <PrivacyLedger open={ledgerOpen} onClose={() => setLedgerOpen(false)} />

      <Modal open={confirmWipe} onClose={() => setConfirmWipe(false)} title="Clear session & wipe memory?">
        <p className="text-[13px] leading-relaxed text-slate-600">
          Every document, version, decoded page raster and pdf.js proxy is released, the version history is erased, and
          any copy in the temporary server workspace is deleted immediately. There is no undo — that is the point.
          Download the versions you need first.
        </p>
        <div className="mt-4 flex gap-2">
          <button className="btn-ghost flex-1" onClick={() => setConfirmWipe(false)}>
            Keep working
          </button>
          <button className="btn-danger flex-1" onClick={doWipe}>
            Wipe now
          </button>
        </div>
      </Modal>

      {purgedBy ? (
        <div className="pointer-events-none fixed bottom-4 left-1/2 z-40 w-[min(92vw,30rem)] -translate-x-1/2">
          <div className="animate-rise">
            <Notice tone="ok" title="Session purged">
              {purgedBy}
            </Notice>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default function App() {
  useEffect(() => {
    if (!kernelInstalled) {
      installPrivacyKernel();
      kernelInstalled = true;
    }
    ensurePdfWorker();

    if ("serviceWorker" in navigator && import.meta.env.PROD) {
      navigator.serviceWorker.register("./sw.js").catch(() => {
        /* offline caching is best-effort; the app works without it */
      });
    }
  }, []);

  return (
    <SessionProvider>
      <Shell />
    </SessionProvider>
  );
}
