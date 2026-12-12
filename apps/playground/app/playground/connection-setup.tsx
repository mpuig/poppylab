"use client";
import { useEffect } from "react";
import { LoaderCircle } from "lucide-react";
import { DirectoryPicker } from "./directory-picker";
import { ModelSettings } from "../model-settings";
import { pageSay } from "@/lib/page-lines";
import { labCompany } from "./companies";
import type { Playground } from "./use-playground";

/**
 * Model settings and the connection: one status row before there is a
 * conversation (the Companies bar follows once there is one), and the
 * address form only when it is needed (another Company's address). The
 * lab's own Companies are picked from the cards in the conversation, or
 * from the bar.
 */
export function ConnectionSetup({ p }: { p: Playground }) {
  const { busy, discovering } = p;
  const language = p.language ?? "en";
  const started = !!p.conversation || !!p.companies.length;
  // An address that isn't one of the cards has to be seen to be sent.
  const form =
    !p.readOnly &&
    (p.addressOpen || (!started && !discovering && !labCompany(p.companyUrl)));
  useEffect(() => {
    if (p.addressOpen) document.getElementById("company-url")?.focus();
  }, [p.addressOpen]);
  return (
    <div className="workspace-setup">
      <ModelSettings onChange={p.configureModel} disabled={busy} />
      {!p.readOnly && (!started || form) && <DirectoryPicker p={p} />}
      {form && (
        <form
          className="setup company-setup"
          onSubmit={p.discover}
          aria-label={pageSay(language, "connectLabel")}
        >
          <div className="company-field">
            <label htmlFor="company-url">
              {pageSay(language, "companyAddress")}
            </label>
            <input
              id="company-url"
              type="url"
              required
              value={p.companyUrl}
              disabled={busy}
              onChange={(event) => p.setCompanyUrl(event.target.value)}
              placeholder="https://company.example"
            />
          </div>
          <button className="connect-button" type="submit" disabled={busy}>
            {discovering ? (
              <>
                <LoaderCircle className="spin" size={15} />{" "}
                {pageSay(language, "connecting")}
              </>
            ) : (
              pageSay(language, "connect")
            )}
          </button>
          {started && (
            <button
              type="button"
              className="text-button"
              disabled={busy}
              onClick={() => p.setAddressOpen(false)}
            >
              {pageSay(language, "cancel")}
            </button>
          )}
          {started && p.addError && (
            <p className="error-message" role="alert">
              {p.addError}
            </p>
          )}
        </form>
      )}
      {!started && (
        <div className="connection-row">
          {discovering ? (
            <span className="quiet">
              <LoaderCircle className="spin" size={13} />{" "}
              {pageSay(language, "connectingTo", {
                name:
                  labCompany(p.companyUrl)?.name ??
                  pageSay(language, "theCompany"),
              })}
            </span>
          ) : (
            <span className="quiet">
              {pageSay(language, "notConnectedYet")}
            </span>
          )}
          <span className="connection-actions">
            {!form && (
              <button
                type="button"
                className="text-button inspect-link"
                disabled={busy}
                onClick={() => p.setAddressOpen(true)}
              >
                {pageSay(language, "useAnotherAddress")}
              </button>
            )}
          </span>
        </div>
      )}
    </div>
  );
}
