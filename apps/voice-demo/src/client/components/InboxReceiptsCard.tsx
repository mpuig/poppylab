import React, { useState } from "react";
import {
  Inbox,
  ReceiptText,
  RefreshCw,
  CheckCircle2,
  Clock,
  KeyRound,
  HelpCircle,
  Copy,
  Check,
  ShieldCheck,
} from "lucide-react";
import type { ActionReceipt, PendingItem } from "../../shared/types.ts";

type InboxReceiptsCardProps = {
  pending: PendingItem[];
  receipts: ActionReceipt[];
  activeConversationId: string | undefined;
  refreshing: boolean;
  pendingRefreshFailed: boolean;
  onRefreshPending: () => void;
  onOpenConversation: (conversationId: string) => void;
};

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatDateShort(ts: number): string {
  return new Date(ts).toLocaleDateString([], {
    day: "numeric",
    month: "short",
  });
}

function companyAccent(name: string): string {
  const lower = name.toLowerCase();
  if (lower.includes("juniper")) return "#17342b";
  if (lower.includes("lantern")) return "#c62f1e";
  if (lower.includes("harborline")) return "#073b5c";
  if (lower.includes("northwind")) return "#1d6882";
  if (lower.includes("fernwick")) return "#2c5a41";
  return "#0d5c4a";
}

function formatCents(cents: number, currency = "USD"): string {
  const amount = cents / 100;
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `$${amount.toFixed(2)}`;
  }
}

function extractAmount(terms: Record<string, unknown>): string | null {
  const currency = typeof terms.currency === "string" ? terms.currency : "USD";
  for (const key of [
    "total_cents",
    "amount_cents",
    "price_cents",
    "paid_cents",
    "fee_cents",
  ]) {
    const val = terms[key];
    if (typeof val === "number" && val > 0) {
      return formatCents(val, currency);
    }
  }
  return null;
}

const IGNORED_TERM_KEYS = new Set([
  "currency",
  "payment",
  "inventory_version",
  "booking_version",
  "idempotency_key",
  "flight_id",
  "fare_code",
  "total_cents",
  "amount_cents",
  "price_cents",
  "paid_cents",
]);

const FRIENDLY_LABELS: Record<string, string> = {
  product: "Product",
  product_id: "Product",
  quantity: "Quantity",
  delivery_day: "Delivery",
  flight_number: "Flight",
  route: "Route",
  departure: "Departure",
  fare: "Fare",
  cabin: "Cabin",
  seat: "Seat",
  to_seat: "Seat",
  checked_bags: "Checked bags",
  plan: "Plan",
  to_plan: "New plan",
  effective_date: "Starts on",
  autopay_enabled: "Autopay",
  alert_threshold_cents: "Monthly alert",
  recipient: "Recipient",
};

function formatTermDisplay(key: string, val: unknown): string {
  if (val === null || val === undefined) return "—";
  if (typeof val === "boolean") return val ? "Enabled" : "Disabled";
  if (typeof val === "number" && key.endsWith("_cents")) {
    return formatCents(val);
  }
  if (typeof val === "string") {
    // Format ISO dates nicely
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(val)) {
      return val.slice(0, 16).replace("T", " · ");
    }
    return val;
  }
  if (typeof val === "number") return String(val);
  return JSON.stringify(val);
}

function compactRef(ref: string): string {
  if (ref.length <= 14) return ref;
  return `${ref.slice(0, 9)}…${ref.slice(-4)}`;
}

function cleanHeadline(rec: ActionReceipt): string {
  const raw = rec.spoken || rec.summary || rec.result || "";
  return raw
    .replace(/\s*No payment or order placed\.?/gi, "")
    .replace(/\s*Fictional [^.]+\.?/gi, "")
    .trim();
}

function ReceiptTicket({ rec }: { rec: ActionReceipt }): React.JSX.Element {
  const [copied, setCopied] = useState(false);
  const accent = companyAccent(rec.company.name);
  const amount = extractAmount(rec.terms);
  const headline = cleanHeadline(rec);

  const displayTerms = Object.entries(rec.terms)
    .filter(
      ([k, v]) => !IGNORED_TERM_KEYS.has(k) && v !== undefined && v !== null,
    )
    .slice(0, 4);

  const handleCopy = () => {
    if (!rec.reference || !navigator.clipboard) return;
    void navigator.clipboard.writeText(rec.reference).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    });
  };

  return (
    <li
      className="receipt-ticket"
      style={{ "--receipt-accent": accent } as React.CSSProperties}
    >
      <div className="receipt-ticket-head">
        <div className="receipt-brand-row">
          <span className="receipt-accent-dot" aria-hidden="true" />
          <span className="receipt-company">{rec.company.name}</span>
        </div>
        {amount ? (
          <span className="receipt-amount">{amount}</span>
        ) : rec.userSaid ? null : (
          <span className="receipt-verified-tag">
            <CheckCircle2 size={12} />
            OK
          </span>
        )}
      </div>

      {headline && <p className="receipt-headline">{headline}</p>}

      {displayTerms.length > 0 && (
        <dl className="receipt-kv">
          {displayTerms.map(([k, v]) => (
            <div key={k} className="receipt-kv-row">
              <dt>{FRIENDLY_LABELS[k] ?? k.replace(/_/g, " ")}</dt>
              <dd>{formatTermDisplay(k, v)}</dd>
            </div>
          ))}
        </dl>
      )}

      <div className="receipt-perforation" aria-hidden="true" />

      <div className="receipt-footer">
        <span className="receipt-stamp">
          {!rec.userSaid && <ShieldCheck size={12} />}
          {rec.userSaid
            ? "User-reported done (not company-confirmed)"
            : rec.approver === "agent"
              ? "Standing rule"
              : "Approved"}{" "}
          · {rec.changedAt === undefined ? "Recorded" : "Status updated"}{" "}
          {formatDateShort(rec.changedAt ?? rec.recordedAt)},{" "}
          {formatTime(rec.changedAt ?? rec.recordedAt)}
        </span>

        {rec.reference && (
          <button
            type="button"
            className="receipt-ref-btn"
            onClick={handleCopy}
            title={`Copy reference: ${rec.reference}`}
          >
            <span>{compactRef(rec.reference)}</span>
            {copied ? <Check size={11} /> : <Copy size={11} />}
          </button>
        )}
      </div>
    </li>
  );
}

export function InboxReceiptsCard({
  pending,
  receipts,
  activeConversationId,
  refreshing,
  pendingRefreshFailed,
  onRefreshPending,
  onOpenConversation,
}: InboxReceiptsCardProps): React.JSX.Element {
  const [tab, setTab] = useState<"pending" | "receipts">("pending");

  return (
    <div className="inbox-card">
      <div className="inbox-header">
        <div className="inbox-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "pending"}
            className={`inbox-tab ${tab === "pending" ? "active" : ""}`}
            onClick={() => setTab("pending")}
          >
            <Inbox size={14} />
            <span>Pending</span>
            {pending.length > 0 && (
              <span className="count-badge">{pending.length}</span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "receipts"}
            className={`inbox-tab ${tab === "receipts" ? "active" : ""}`}
            onClick={() => setTab("receipts")}
          >
            <ReceiptText size={14} />
            <span>Receipts</span>
            {receipts.length > 0 && (
              <span className="count-badge muted">{receipts.length}</span>
            )}
          </button>
        </div>

        {tab === "pending" && (
          <button
            type="button"
            className="icon-btn"
            onClick={onRefreshPending}
            disabled={refreshing}
            title="Refresh pending items"
            aria-label="Refresh pending items"
          >
            <RefreshCw size={14} className={refreshing ? "spin" : ""} />
          </button>
        )}
      </div>

      {tab === "pending" ? (
        pending.length === 0 ? (
          <p className="inbox-empty">
            {refreshing
              ? "Checking for pending items…"
              : pendingRefreshFailed
                ? "Could not refresh pending items. Try refreshing again."
                : "Nothing waiting for you right now."}
          </p>
        ) : (
          <ul className="inbox-list">
            {pending.map((item, idx) => {
              const isCurrent = item.conversation === activeConversationId;
              return (
                <li
                  key={`${item.conversation}-${item.kind}-${item.proposal?.id ?? idx}`}
                  className="inbox-item"
                >
                  <button
                    type="button"
                    className={`inbox-item-btn ${isCurrent ? "current" : ""}`}
                    onClick={() => onOpenConversation(item.conversation)}
                  >
                    <span className={`inbox-kind kind-${item.kind}`}>
                      {item.kind === "proposal" && <Clock size={12} />}
                      {item.kind === "signin" && <KeyRound size={12} />}
                      {item.kind === "question" && <HelpCircle size={12} />}
                      {item.company?.name ?? "Iris"}
                    </span>
                    <span className="inbox-text">{item.text}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )
      ) : receipts.length === 0 ? (
        <p className="inbox-empty">
          No receipts yet. Completed actions and user-reported outcomes appear
          here.
        </p>
      ) : (
        <ul className="inbox-list">
          {receipts.map((rec) => (
            <ReceiptTicket key={rec.id} rec={rec} />
          ))}
        </ul>
      )}
    </div>
  );
}
