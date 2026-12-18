/** Copy for the development-only memory control. */
export const forgetMemoryLines = {
  en: {
    label: "Forget agent memory",
    confirm: (turns: number) =>
      `Forget ${turns} model dialogue ${turns === 1 ? "entry" : "entries"} in this conversation? The visible transcript, permissions, proposals and standing rules will stay. Any saved draft will become invalid.`,
    preparing: "Preparing to forget agent memory…",
    cancelled: "Memory reset cancelled.",
    notPrepared:
      "Could not prepare the memory reset. No confirmation was sent.",
    unconfirmed: "Could not confirm whether agent memory was forgotten.",
    forgotten: "Agent memory forgotten.",
  },
  es: {
    label: "Olvidar la memoria del agente",
    confirm: (turns: number) =>
      `¿Olvidar ${turns} ${turns === 1 ? "entrada" : "entradas"} del diálogo del modelo en esta conversación? Se conservarán la transcripción visible, los permisos, las propuestas y las reglas permanentes. Cualquier borrador guardado quedará invalidado.`,
    preparing: "Preparando el borrado de la memoria del agente…",
    cancelled: "Borrado de memoria cancelado.",
    notPrepared:
      "No se pudo preparar el borrado de memoria. No se envió ninguna confirmación.",
    unconfirmed: "No se pudo confirmar si se borró la memoria del agente.",
    forgotten: "Se borró la memoria del agente.",
  },
  ca: {
    label: "Oblida la memòria de l’agent",
    confirm: (turns: number) =>
      `Vols oblidar ${turns} ${turns === 1 ? "entrada" : "entrades"} del diàleg del model en aquesta conversa? Es conservaran la transcripció visible, els permisos, les propostes i les regles permanents. Qualsevol esborrany desat quedarà invalidat.`,
    preparing: "S’està preparant l’esborrament de la memòria de l’agent…",
    cancelled: "S’ha cancel·lat l’esborrament de la memòria.",
    notPrepared:
      "No s’ha pogut preparar l’esborrament de la memòria. No s’ha enviat cap confirmació.",
    unconfirmed:
      "No s’ha pogut confirmar si s’ha esborrat la memòria de l’agent.",
    forgotten: "S’ha esborrat la memòria de l’agent.",
  },
  fr: {
    label: "Effacer la mémoire de l’agent",
    confirm: (turns: number) =>
      `Effacer ${turns} ${turns === 1 ? "entrée" : "entrées"} du dialogue du modèle dans cette conversation ? La transcription visible, les autorisations, les propositions et les règles permanentes seront conservées. Tout brouillon enregistré deviendra invalide.`,
    preparing: "Préparation de l’effacement de la mémoire de l’agent…",
    cancelled: "Effacement de la mémoire annulé.",
    notPrepared:
      "Impossible de préparer l’effacement de la mémoire. Aucune confirmation n’a été envoyée.",
    unconfirmed:
      "Impossible de confirmer si la mémoire de l’agent a été effacée.",
    forgotten: "La mémoire de l’agent a été effacée.",
  },
};
