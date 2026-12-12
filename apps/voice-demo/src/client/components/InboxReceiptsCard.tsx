import React, { useState } from "react";
import {
  Inbox,
  ReceiptText,
  RefreshCw,
  CheckCircle2,
  Clock,
  KeyRound,
  HelpCircle,
} from "lucide-react";
import type { ActionReceipt, PendingItem } from "../../shared/types.ts";

type InboxReceiptsCardProps = {
  pending: PendingItem[];
  receipts: ActionReceipt[];
  activeConversationId: string | undefined;
  refreshing: boolean;
  onRefreshPending: () => void;
  onOpenConversation: (conversationId: string) => void;
};

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function InboxReceiptsCard({
  pending,
  receipts,
  activeConversationId,
  refreshing,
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
            <span>Pendientes</span>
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
            <span>Recibos</span>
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
            title="Actualizar pendientes"
            aria-label="Actualizar pendientes"
          >
            <RefreshCw size={14} className={refreshing ? "spin" : ""} />
          </button>
        )}
      </div>

      {tab === "pending" ? (
        pending.length === 0 ? (
          <p className="inbox-empty">No tienes nada pendiente ahora mismo.</p>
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
          Aquí aparecerán los recibos verificables de tus reservas, pedidos y
          cambios aprobados.
        </p>
      ) : (
        <ul className="inbox-list">
          {receipts.map((rec) => (
            <li key={rec.id} className="receipt-item">
              <div className="receipt-top">
                <span className="receipt-company">
                  <CheckCircle2 size={13} />
                  {rec.company.name}
                </span>
                <span className="receipt-time">
                  {formatTime(rec.recordedAt)}
                </span>
              </div>
              <p className="receipt-text">
                {rec.result || rec.summary || rec.spoken}
              </p>
              {rec.reference && (
                <span className="receipt-ref">Ref: {rec.reference}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
