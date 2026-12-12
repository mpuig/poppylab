import React, { useState } from "react";
import { KeyRound, ShieldCheck, Fingerprint, AlertCircle } from "lucide-react";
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
  target,
  allowedTargets,
  busy,
  error,
  onChangeTarget,
  onCreatePasskey,
  onSignInPasskey,
  onConnectTokens,
}: AuthPanelProps): React.JSX.Element {
  const [tab, setTab] = useState<"passkey" | "tokens">("passkey");
  const [label, setLabel] = useState("Poppy Voice");
  const [accessToken, setAccessToken] = useState("");
  const [refreshToken, setRefreshToken] = useState("");

  const isRemoteFromLocalhost =
    typeof window !== "undefined" &&
    window.location.hostname === "localhost" &&
    target.startsWith("https://");

  const handleTokenSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const at = accessToken.trim();
    const rt = refreshToken.trim();
    if (!at || !rt) return;
    const parts = at.split(".");
    const session = parts[2] ?? "imported";
    onConnectTokens({
      session,
      accessToken: at,
      accessTokenExpiresAt: Date.now() + 14 * 60_000,
      refreshToken: rt,
      refreshTokenExpiresAt: Date.now() + 30 * 86_400_000,
    });
  };

  return (
    <section className="auth-shell">
      <div className="auth-card">
        <div className="auth-eyebrow">
          <ShieldCheck size={15} />
          <span>PAP 1.0 · /api/v1 External Client</span>
        </div>
        <h1 className="auth-title">{copy.authTitle}</h1>
        <p className="auth-desc">{copy.authDescription}</p>

        <div className="field-group">
          <label className="field-label" htmlFor="auth-target">
            {copy.targetServer}
          </label>
          <select
            id="auth-target"
            className="input"
            value={target}
            onChange={(e) => onChangeTarget(e.target.value)}
            disabled={busy}
          >
            {allowedTargets.map((origin) => (
              <option key={origin} value={origin}>
                {origin === "http://localhost:3000"
                  ? `${origin} (Local)`
                  : origin}
              </option>
            ))}
          </select>
        </div>

        <div className="segmented-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "passkey"}
            className={`tab-btn ${tab === "passkey" ? "active" : ""}`}
            onClick={() => setTab("passkey")}
          >
            <Fingerprint size={15} />
            {copy.usePasskeyTab}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "tokens"}
            className={`tab-btn ${tab === "tokens" ? "active" : ""}`}
            onClick={() => setTab("tokens")}
          >
            <KeyRound size={15} />
            {copy.useTokensTab}
          </button>
        </div>

        {isRemoteFromLocalhost && (
          <div className="notice-amber">
            <AlertCircle size={16} />
            <span>{copy.crossOriginNotice}</span>
          </div>
        )}

        {tab === "passkey" ? (
          <div className="auth-passkey-pane">
            <div className="field-group">
              <label className="field-label" htmlFor="account-label">
                {copy.accountLabel}
              </label>
              <input
                id="account-label"
                className="input"
                type="text"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder={copy.accountLabelPlaceholder}
                disabled={busy}
              />
            </div>

            <div className="auth-actions">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => onCreatePasskey(label)}
                disabled={busy}
              >
                <Fingerprint size={16} />
                {copy.createPasskey}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={onSignInPasskey}
                disabled={busy}
              >
                {copy.signInPasskey}
              </button>
            </div>
          </div>
        ) : (
          <form className="auth-tokens-pane" onSubmit={handleTokenSubmit}>
            <div className="field-group">
              <label className="field-label" htmlFor="access-token">
                {copy.accessTokenLabel}
              </label>
              <input
                id="access-token"
                className="input mono"
                type="password"
                value={accessToken}
                onChange={(e) => setAccessToken(e.target.value)}
                placeholder="poppy_at.…"
                disabled={busy}
                required
              />
            </div>
            <div className="field-group">
              <label className="field-label" htmlFor="refresh-token">
                {copy.refreshTokenLabel}
              </label>
              <input
                id="refresh-token"
                className="input mono"
                type="password"
                value={refreshToken}
                onChange={(e) => setRefreshToken(e.target.value)}
                placeholder="poppy_rt.…"
                disabled={busy}
                required
              />
            </div>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={busy || !accessToken.trim() || !refreshToken.trim()}
            >
              <KeyRound size={16} />
              {copy.connectWithTokens}
            </button>
          </form>
        )}

        {error && (
          <div className="notice-danger" role="alert">
            <AlertCircle size={16} />
            <span>{error}</span>
          </div>
        )}
      </div>
    </section>
  );
}
