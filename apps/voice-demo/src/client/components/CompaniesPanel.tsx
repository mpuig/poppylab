import { Building2, Plus, ExternalLink } from "lucide-react";
import type {
  ConversationState,
  Language,
  OfferedCompany,
} from "../../shared/types.ts";
import { COPY } from "../lib/i18n.ts";

export function CompaniesPanel({
  language,
  conversation,
  companiesCatalog,
  turnBusy,
  onNewConversation,
  onSignIn,
  onConnectCompany,
}: {
  language: Language;
  conversation: ConversationState | null;
  companiesCatalog: OfferedCompany[];
  turnBusy: boolean;
  onNewConversation: () => void;
  onSignIn: (origin: string) => void;
  onConnectCompany: (company: OfferedCompany) => void;
}) {
  const copy = COPY[language];
  return (
    <div className="companies-card">
      <div className="companies-header">
        <h3>
          <Building2 size={15} />
          {copy.companiesTitle}
        </h3>
        <button type="button" className="link-btn" onClick={onNewConversation}>
          <Plus size={13} />
          {copy.newConversation}
        </button>
      </div>

      {conversation && conversation.companies.length > 0 && (
        <ul className="connected-list">
          {conversation.companies.map((c) => (
            <li key={c.origin} className="connected-item">
              <div>
                <span className="company-name">{c.name}</span>
                <span
                  className={`status-dot-label ${
                    c.accessLost
                      ? "lost"
                      : c.signedIn
                        ? "on"
                        : c.signingIn
                          ? "pending"
                          : "off"
                  }`}
                >
                  {c.accessLost
                    ? copy.accessLost
                    : c.signedIn
                      ? copy.signedIn
                      : c.signingIn
                        ? copy.signingIn
                        : copy.signedOut}
                </span>
              </div>
              {conversation?.active && (!c.signedIn || c.accessLost) && (
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  onClick={() => onSignIn(c.origin)}
                >
                  <ExternalLink size={12} />
                  {copy.signInAction}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {companiesCatalog.length > 0 && (
        <div className="catalog-section">
          <p className="catalog-hint">{copy.connectCompanyHint}</p>
          <div className="catalog-chips">
            {companiesCatalog
              .filter(
                (item) =>
                  !conversation?.companies.some((c) => c.origin === item.url),
              )
              .map((item) => (
                <button
                  key={item.url}
                  type="button"
                  className="catalog-chip"
                  disabled={turnBusy}
                  onClick={() => onConnectCompany(item)}
                >
                  <span>{item.name}</span>
                  {item.area && <span className="chip-area">{item.area}</span>}
                </button>
              ))}
          </div>
        </div>
      )}
    </div>
  );
}
