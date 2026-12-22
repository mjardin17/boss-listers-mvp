import { useEffect, useState } from "react";
import { useRouter } from "next/router";

// A small Back / Home pill for the installed phone app, which has no browser
// bar and no menu. Shown only when running as an installed app, and never on
// the main screen itself.
const HOME_PATH = "/command";
const HIDDEN_ON = new Set([HOME_PATH, "/login"]);

function isInstalledApp() {
  if (typeof window === "undefined") return false;
  return (
    window.navigator.standalone === true ||
    (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches)
  );
}

export default function AppNavBar() {
  const router = useRouter();
  const [installed, setInstalled] = useState(false);

  useEffect(() => {
    setInstalled(isInstalledApp());
  }, []);

  if (!installed || HIDDEN_ON.has(router.pathname)) return null;

  const goBack = () => {
    if (window.history.length > 1) router.back();
    else router.push(HOME_PATH);
  };

  const buttonStyle = {
    background: "transparent",
    border: "none",
    color: "#fff",
    font: "600 14px system-ui, sans-serif",
    padding: "10px 14px",
    minHeight: 44,
    cursor: "pointer",
  };

  return (
    <nav
      aria-label="App navigation"
      style={{
        position: "fixed",
        left: 12,
        bottom: "calc(12px + env(safe-area-inset-bottom, 0px))",
        zIndex: 2147483000,
        display: "flex",
        alignItems: "center",
        background: "rgba(20, 24, 36, 0.92)",
        border: "1px solid rgba(255,255,255,0.18)",
        borderRadius: 999,
        boxShadow: "0 4px 16px rgba(0,0,0,0.4)",
      }}
    >
      <button type="button" style={buttonStyle} onClick={goBack}>
        ‹ Back
      </button>
      <span aria-hidden="true" style={{ width: 1, height: 22, background: "rgba(255,255,255,0.25)" }} />
      <button type="button" style={buttonStyle} onClick={() => router.push(HOME_PATH)}>
        Home
      </button>
    </nav>
  );
}
