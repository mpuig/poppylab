import type { Language } from "../../shared/types.ts";
import { COPY } from "../lib/i18n.ts";

export function AboutVoiceDialog({
  language,
  close,
}: {
  language: Language;
  close: () => void;
}) {
  const copy = COPY[language];
  return (
    <div className="drawer-backdrop" onClick={close} role="presentation">
      <div
        className="auth-card"
        role="dialog"
        aria-modal="true"
        aria-label={
          language === "es" ? "Acerca de Poppy Voice" : "About Poppy Voice"
        }
        onClick={(e) => e.stopPropagation()}
        style={{
          maxWidth: 480,
          margin: "auto",
          position: "relative",
          alignSelf: "center",
        }}
      >
        <div className="drawer-header" style={{ padding: 0, border: 0 }}>
          <h2>
            {language === "es" ? "Acerca de Poppy Voice" : "About Poppy Voice"}
          </h2>
          <button
            type="button"
            className="icon-btn"
            onClick={close}
            aria-label={copy.close}
          >
            ×
          </button>
        </div>
        <p className="auth-desc" style={{ marginTop: 12 }}>
          {language === "es"
            ? "Poppy Voice es un cliente de voz manos libres para Iris, el agente personal de Poppy Lab construido sobre el Personal Agent Protocol (PAP 1.0)."
            : "Poppy Voice is a hands-free voice client for Iris, the Personal Agent in Poppy Lab built on the Personal Agent Protocol (PAP 1.0)."}
        </p>
        <p className="auth-desc">
          {language === "es"
            ? "Permite conversar en tiempo real por voz, descubrir empresas compatibles en Poppy Services Search, iniciar sesión de forma segura con passkeys y aprobar acciones concretas antes de que se ejecuten."
            : "It lets you talk naturally in real time, discover compatible services through Poppy Services Search, sign in securely with passkeys, and review and approve exact action terms before anything runs."}
        </p>
        <p className="auth-desc" style={{ marginBottom: 0 }}>
          <a
            href="https://poppylab.dev"
            target="_blank"
            rel="noopener noreferrer"
            style={{ color: "var(--green)", fontWeight: 600 }}
          >
            Poppy Lab (poppylab.dev) ↗
          </a>{" "}
          ·{" "}
          <a
            href="https://search.poppylab.dev"
            target="_blank"
            rel="noopener noreferrer"
            style={{ color: "var(--green)", fontWeight: 600 }}
          >
            Poppy Services Search ↗
          </a>
        </p>
      </div>
    </div>
  );
}
