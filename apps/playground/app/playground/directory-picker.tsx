"use client";
import { useState, useRef } from "react";
import { Search, X } from "lucide-react";
import type { Playground } from "./use-playground";
import styles from "./directory-picker.module.css";

const copy = {
  en: [
    "Search directory",
    "Find a company by task or name",
    "Search",
    "No matching companies.",
    "Directory unavailable. You can still enter an address.",
    "Select a result to fill in its address. Check the domain before connecting.",
    "Close",
  ],
  es: [
    "Buscar en el directorio",
    "Busca por tarea o empresa",
    "Buscar",
    "No hay empresas que coincidan.",
    "Directorio no disponible. Puedes introducir una dirección.",
    "Elige un resultado para rellenar la dirección. Comprueba el dominio antes de conectar.",
    "Cerrar",
  ],
  ca: [
    "Cerca al directori",
    "Cerca per tasca o empresa",
    "Cerca",
    "Cap empresa coincideix amb la cerca.",
    "Directori no disponible. Pots introduir una adreça.",
    "Tria un resultat per emplenar l’adreça. Comprova el domini abans de connectar.",
    "Tanca",
  ],
  fr: [
    "Rechercher dans l’annuaire",
    "Rechercher une tâche ou une entreprise",
    "Rechercher",
    "Aucune entreprise trouvée.",
    "Annuaire indisponible. Vous pouvez saisir une adresse.",
    "Sélectionnez un résultat pour remplir l’adresse. Vérifiez le domaine avant la connexion.",
    "Fermer",
  ],
} as const;
type Entry = {
  name: string;
  origin: string;
  summary: string;
  channels: string[];
};
export function DirectoryPicker({ p }: { p: Playground }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [title, label, search, empty, error, note, close] =
    copy[p.language ?? "en"];
  const [results, setResults] = useState<Entry[]>([]);
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  return (
    <>
      <button
        className="text-button"
        type="button"
        disabled={p.busy}
        onClick={() => dialog.current?.showModal()}
      >
        <Search size={14} /> {title}
      </button>
      <dialog ref={dialog} className={styles.picker} aria-label={title}>
        <header>
          <strong>{title}</strong>
          <button
            type="button"
            aria-label={close}
            onClick={() => dialog.current?.close()}
          >
            <X size={18} />
          </button>
        </header>
        <p>{note}</p>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const intent = String(
              new FormData(e.currentTarget).get("intent"),
            ).trim();
            if (!intent || pending) return;
            setPending(true);
            setResults([]);
            setMessage("");
            try {
              const response = await fetch("/api/directory", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ intent }),
              });
              if (!response.ok) throw Error();
              const { services } = await response.json();
              setResults(services);
              if (!services.length) setMessage(empty);
            } catch {
              setMessage(error);
            } finally {
              setPending(false);
            }
          }}
        >
          <input
            name="intent"
            type="search"
            aria-label={label}
            placeholder={label}
            required
            maxLength={300}
            readOnly={pending}
            onChange={() => {
              setResults([]);
              setMessage("");
            }}
          />
          <button disabled={pending}>{pending ? "…" : search}</button>
        </form>
        <div role="status">{message}</div>
        {results.map((s) => (
          <button
            key={s.origin}
            className={styles.result}
            type="button"
            disabled={p.busy}
            onClick={() => {
              p.setCompanyUrl(s.origin);
              p.setAddressOpen(true);
              dialog.current?.close();
            }}
          >
            <strong>{s.name}</strong>
            <small>
              {s.origin} · {s.channels.join(" · ")}
            </small>
            {s.summary}
          </button>
        ))}
      </dialog>
    </>
  );
}
