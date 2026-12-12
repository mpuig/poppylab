import React from "react";
import { Fingerprint, ShieldCheck } from "lucide-react";
import type { SessionTokens } from "../../shared/types.ts";
import type { Copy } from "../lib/i18n.ts";

type AuthPanelProps = {
  copy: Copy;
  target: string;
  allowedTargets: string[];
  busy: boolean;
  error: string | null;
  onChangeTarget: (target: string) => void;
  onCreatePasskey: (label: string) => void;
  onSignInPasskey: () => void;
  onConnectTokens: (tokens: SessionTokens) => void;
};

export function AuthPanel({
  copy,
  busy,
  error,
  onCreatePasskey,
  onSignInPasskey,
}: AuthPanelProps): React.JSX.Element {
  return (
    <section className="auth-shell">
      <div className="auth-card">
        <div className="auth-eyebrow">
          <ShieldCheck size={15} />
          <span>Poppy Voice · Iris</span>
        </div>
        <h1 className="auth-title">{copy.authTitle}</h1>
        <p className="auth-desc">{copy.authDescription}</p>

        <div className="auth-actions" style={{ marginTop: 22, gap: 12 }}>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => onCreatePasskey("Poppy Voice")}
          >
            <Fingerprint size={16} />
            {copy.createPasskey}
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={busy}
            onClick={onSignInPasskey}
          >
            {copy.signInPasskey}
          </button>
        </div>

        {error && (
          <div className="notice-danger" role="alert">
            {error}
          </div>
        )}
      </div>
    </section>
  );
}
