/**
 * The words a proposal's card says around the Company's terms, and the
 * inbox's line for what waits, in each language the agent speaks
 * (`language.ts`): a card's title, the label of each field the lab's own
 * kinds lay out, the words for a value that isn't there, how a finished
 * proposal ended and why one waits again. The Company's own values (a
 * dish, a product, a status, its result sentence) are never translated.
 *
 * English is what the agent's questions read (`approval-question.ts` takes
 * the English labels and says them in the conversation's language itself).
 *
 * Plain data and no I/O.
 */
import { listIn, type Language } from "./language";

export type CardTitle =
  | "profile"
  | "supportCase"
  | "supportClose"
  | "refund"
  | "booking"
  | "order"
  | "checkout"
  | "deliveryDay"
  | "basket"
  | "delivery"
  | "other";

type Words = {
  titles: Record<CardTitle, string>;
  labels: {
    slot: string;
    caseStatus: string;
    name: string;
    email: string;
    address: string;
    deliveryDay: string;
    basket: string;
    delivery: string;
    item: string;
  };
  notProvided: string;
  removed: string;
  notInOrder: string;
  units: string;
  /** Why a proposal waits again, for its line in the inbox. */
  again: {
    newTerms: string;
    refused: string;
    agentDeclined: (agent: string) => string;
    notApplied: string;
  };
  /** How a finished proposal ended, Poppy's note under its line. */
  ended: {
    byAgent: (agent: string) => string;
    byYou: string;
    declined: (agent: string, company: string) => string;
    refusedThenExpired: (company: string) => string;
    newTermsExpired: (company: string) => string;
    expired: string;
    askAgain: string;
    /** The User checked an approval whose outcome was unknown. */
    saidDone: (company: string) => string;
    saidNotDone: (company: string) => string;
  };
};

export const CARD_WORDS: Record<Language, Words> = {
  en: {
    titles: {
      profile: "Update fictional profile",
      supportCase: "Open support request",
      supportClose: "Close support case",
      refund: "Review refund",
      booking: "Review booking change",
      order: "Review order change",
      checkout: "Review checkout",
      deliveryDay: "Change delivery day",
      basket: "Update basket",
      delivery: "Update recurring delivery",
      other: "Review Company proposal",
    },
    labels: {
      slot: "Delivery slot",
      caseStatus: "Case status",
      name: "Name",
      email: "Test email",
      address: "Future delivery address",
      deliveryDay: "Recurring delivery day",
      basket: "Basket",
      delivery: "Recurring delivery",
      item: "Item",
    },
    notProvided: "Not provided",
    removed: "Removed",
    notInOrder: "Not in the order",
    units: "unit(s)",
    again: {
      newTerms: "Came back with new terms",
      refused: "Last approval refused",
      agentDeclined: (agent) => `${agent}’s approval declined`,
      notApplied: "Standing instruction did not apply",
    },
    ended: {
      byAgent: (agent) => `Approved by ${agent} on your standing instruction.`,
      byYou: "Approved by you.",
      declined: (agent, company) =>
        `You declined this, so ${agent} sent no approval to ${company} and nothing was done. Ask for the change again if you still want it.`,
      refusedThenExpired: (company) =>
        `This proposal was approved, but ${company} refused the approval and did nothing. Its terms then ran out.`,
      newTermsExpired: (company) =>
        `${company} returned these terms instead of performing the ones that were approved. These terms ran out before they were approved, so nothing was done.`,
      expired:
        "This proposal ran out before it was approved, so nothing was done.",
      askAgain: "Ask for the change again to get new terms.",
      saidDone: (company) =>
        `You checked and said this was done. ${company} didn't confirm it here.`,
      saidNotDone: (company) =>
        `You checked and said this wasn't done, so its approval won't be sent again. Ask ${company} for the change again if you still want it.`,
    },
  },
  es: {
    titles: {
      profile: "Actualizar el perfil ficticio",
      supportCase: "Abrir una solicitud de soporte",
      supportClose: "Cerrar el caso de soporte",
      refund: "Revisar el reembolso",
      booking: "Revisar el cambio de reserva",
      order: "Revisar el cambio de pedido",
      checkout: "Revisar el pedido",
      deliveryDay: "Cambiar el día de entrega",
      basket: "Actualizar la cesta",
      delivery: "Actualizar la entrega periódica",
      other: "Revisar la propuesta de la empresa",
    },
    labels: {
      slot: "Franja de entrega",
      caseStatus: "Estado del caso",
      name: "Nombre",
      email: "Correo de prueba",
      address: "Dirección de entrega futura",
      deliveryDay: "Día de la entrega periódica",
      basket: "Cesta",
      delivery: "Entrega periódica",
      item: "Artículo",
    },
    notProvided: "No indicado",
    removed: "Quitado",
    notInOrder: "No está en el pedido",
    units: "unidad(es)",
    again: {
      newTerms: "Volvió con términos nuevos",
      refused: "Última aprobación rechazada",
      agentDeclined: (agent) => `Aprobación de ${agent} rechazada`,
      notApplied: "La instrucción permanente no se aplicó",
    },
    ended: {
      byAgent: (agent) =>
        `Aprobada por ${agent} según tu instrucción permanente.`,
      byYou: "Aprobada por ti.",
      declined: (agent, company) =>
        `La rechazaste, así que ${agent} no envió ninguna aprobación a ${company} y no se hizo nada. Vuelve a pedir el cambio si aún lo quieres.`,
      refusedThenExpired: (company) =>
        `Esta propuesta se aprobó, pero ${company} rechazó la aprobación y no hizo nada. Luego sus términos caducaron.`,
      newTermsExpired: (company) =>
        `${company} devolvió estos términos en lugar de ejecutar los aprobados. Caducaron antes de aprobarse, así que no se hizo nada.`,
      expired:
        "Esta propuesta caducó antes de aprobarse, así que no se hizo nada.",
      askAgain: "Vuelve a pedir el cambio para recibir términos nuevos.",
      saidDone: (company) =>
        `Lo comprobaste y dijiste que se hizo. ${company} no lo confirmó aquí.`,
      saidNotDone: (company) =>
        `Lo comprobaste y dijiste que no se hizo, así que su aprobación no se volverá a enviar. Vuelve a pedir el cambio a ${company} si aún lo quieres.`,
    },
  },
  ca: {
    titles: {
      profile: "Actualitzar el perfil fictici",
      supportCase: "Obrir una sol·licitud de suport",
      supportClose: "Tancar el cas de suport",
      refund: "Revisar el reemborsament",
      booking: "Revisar el canvi de reserva",
      order: "Revisar el canvi de comanda",
      checkout: "Revisar la comanda",
      deliveryDay: "Canviar el dia d'entrega",
      basket: "Actualitzar la cistella",
      delivery: "Actualitzar l'entrega periòdica",
      other: "Revisar la proposta de l'empresa",
    },
    labels: {
      slot: "Franja d'entrega",
      caseStatus: "Estat del cas",
      name: "Nom",
      email: "Correu de prova",
      address: "Adreça de lliurament futura",
      deliveryDay: "Dia de l'entrega periòdica",
      basket: "Cistella",
      delivery: "Entrega periòdica",
      item: "Article",
    },
    notProvided: "No indicat",
    removed: "Tret",
    notInOrder: "No és a la comanda",
    units: "unitat(s)",
    again: {
      newTerms: "Ha tornat amb termes nous",
      refused: "Última aprovació rebutjada",
      agentDeclined: (agent) => `Aprovació de ${agent} rebutjada`,
      notApplied: "La instrucció permanent no s'ha aplicat",
    },
    ended: {
      byAgent: (agent) =>
        `Aprovada per ${agent} segons la teva instrucció permanent.`,
      byYou: "Aprovada per tu.",
      declined: (agent, company) =>
        `La vas rebutjar, així que ${agent} no va enviar cap aprovació a ${company} i no es va fer res. Torna a demanar el canvi si encara el vols.`,
      refusedThenExpired: (company) =>
        `Aquesta proposta es va aprovar, però ${company} va rebutjar l'aprovació i no va fer res. Després els termes van caducar.`,
      newTermsExpired: (company) =>
        `${company} va retornar aquests termes en lloc d'executar els aprovats. Van caducar abans d'aprovar-se, així que no es va fer res.`,
      expired:
        "Aquesta proposta va caducar abans d'aprovar-se, així que no es va fer res.",
      askAgain: "Torna a demanar el canvi per rebre termes nous.",
      saidDone: (company) =>
        `Ho vas comprovar i vas dir que es va fer. ${company} no ho va confirmar aquí.`,
      saidNotDone: (company) =>
        `Ho vas comprovar i vas dir que no es va fer, així que la seva aprovació no es tornarà a enviar. Torna a demanar el canvi a ${company} si encara el vols.`,
    },
  },
  fr: {
    titles: {
      profile: "Mettre à jour le profil fictif",
      supportCase: "Ouvrir une demande d'assistance",
      supportClose: "Clore le dossier d'assistance",
      refund: "Vérifier le remboursement",
      booking: "Vérifier la modification de réservation",
      order: "Vérifier la modification de commande",
      checkout: "Vérifier la commande",
      deliveryDay: "Changer le jour de livraison",
      basket: "Mettre à jour le panier",
      delivery: "Mettre à jour la livraison récurrente",
      other: "Vérifier la proposition de l'entreprise",
    },
    labels: {
      slot: "Créneau de livraison",
      caseStatus: "Statut du dossier",
      name: "Nom",
      email: "E-mail de test",
      address: "Future adresse de livraison",
      deliveryDay: "Jour de livraison récurrente",
      basket: "Panier",
      delivery: "Livraison récurrente",
      item: "Article",
    },
    notProvided: "Non indiqué",
    removed: "Retiré",
    notInOrder: "Pas dans la commande",
    units: "unité(s)",
    again: {
      newTerms: "Revenue avec de nouvelles conditions",
      refused: "Dernière approbation refusée",
      agentDeclined: (agent) => `Approbation d'${agent} refusée`,
      notApplied: "L'instruction permanente ne s'est pas appliquée",
    },
    ended: {
      byAgent: (agent) =>
        `Approuvée par ${agent} selon votre instruction permanente.`,
      byYou: "Approuvée par vous.",
      declined: (agent, company) =>
        `Vous l'avez refusée, donc ${agent} n'a envoyé aucune approbation à ${company} et rien n'a été fait. Redemandez la modification si vous la voulez toujours.`,
      refusedThenExpired: (company) =>
        `Cette proposition a été approuvée, mais ${company} a refusé l'approbation et n'a rien fait. Ses conditions ont ensuite expiré.`,
      newTermsExpired: (company) =>
        `${company} a renvoyé ces conditions au lieu d'exécuter celles qui avaient été approuvées. Elles ont expiré avant d'être approuvées, donc rien n'a été fait.`,
      expired:
        "Cette proposition a expiré avant d'être approuvée, donc rien n'a été fait.",
      askAgain:
        "Redemandez la modification pour obtenir de nouvelles conditions.",
      saidDone: (company) =>
        `Vous avez vérifié et dit que c'était fait. ${company} ne l'a pas confirmé ici.`,
      saidNotDone: (company) =>
        `Vous avez vérifié et dit que ce n'était pas fait, son approbation ne sera donc pas renvoyée. Redemandez la modification à ${company} si vous la voulez toujours.`,
    },
  },
};

/** What waits in the inbox, in each language (`pending.ts`). */
type Pending = {
  /** "the $88.00 change", from the noun and the amount. */
  proposal: (
    noun: "transfer" | "payment" | "change",
    amount?: string,
  ) => string;
  approve: (what: string) => string;
  check: (what: string) => string;
  finishSignIn: string;
  signInAgain: string;
  giveWrite: string;
  /** More access to read: the exact permissions named, when there are some. */
  giveAccess: (scopes: readonly string[]) => string;
  signIn: string;
  goOn: string;
  invitation: string;
  signOut: string;
  remove: string;
  swap: string;
  which: string;
  connect: string;
  together: string;
};

const nounWith =
  (nouns: Record<"transfer" | "payment" | "change", string>, of: string) =>
  (noun: "transfer" | "payment" | "change", amount?: string) =>
    `${nouns[noun]}${amount ? ` ${of} ${amount}` : ""}`;

export const PENDING_WORDS: Record<Language, Pending> = {
  en: {
    proposal: (noun, amount) => `the ${amount ? `${amount} ` : ""}${noun}`,
    approve: (what) => `Approve or decline ${what}`,
    check: (what) => `Check ${what} you approved: its outcome is unknown`,
    finishSignIn: "Finish signing in on the company’s own page",
    signInAgain: "Sign in again: the company no longer takes your sign-in",
    giveWrite: "Give change permission, if you want the change",
    giveAccess: (scopes) =>
      scopes.length
        ? `Give access to ${listIn("en", scopes)}, read only, to go on`
        : "Give the access your request needs, read only, to go on",
    signIn: "Sign in, read only, to go on",
    goOn: "Say whether to go on with your request",
    invitation: "Answer the invitation to talk with it directly",
    signOut: "Say whether to sign out",
    remove: "Say whether to remove it from the conversation",
    swap: "Say whether to remove a company to make room for another",
    which: "Say which company your request is for",
    connect: "Say whether to connect it and go on",
    together: "Say whether to look at another company too",
  },
  es: {
    proposal: nounWith(
      { transfer: "la transferencia", payment: "el pago", change: "el cambio" },
      "de",
    ),
    approve: (what) => `Aprueba o rechaza ${what}`,
    check: (what) =>
      `Comprueba ${what} que aprobaste: su resultado es desconocido`,
    finishSignIn: "Termina de iniciar sesión en la propia página de la empresa",
    signInAgain: "Vuelve a iniciar sesión: la empresa ya no acepta tu sesión",
    giveWrite: "Da permiso de cambios, si quieres el cambio",
    giveAccess: (scopes) =>
      scopes.length
        ? `Da acceso a ${listIn("es", scopes)}, solo lectura, para seguir`
        : "Da el acceso que necesita tu petición, solo lectura, para seguir",
    signIn: "Inicia sesión, solo lectura, para seguir",
    goOn: "Di si sigo con tu petición",
    invitation: "Responde a la invitación a hablar directamente",
    signOut: "Di si cierro la sesión",
    remove: "Di si la quito de la conversación",
    swap: "Di si quito una empresa para hacer sitio a otra",
    which: "Di para qué empresa es tu petición",
    connect: "Di si la conecto y sigo",
    together: "Di si miro también en otra empresa",
  },
  ca: {
    proposal: nounWith(
      {
        transfer: "la transferència",
        payment: "el pagament",
        change: "el canvi",
      },
      "de",
    ),
    approve: (what) => `Aprova o rebutja ${what}`,
    check: (what) =>
      `Comprova ${what} que vas aprovar: el resultat és desconegut`,
    finishSignIn: "Acaba d'iniciar sessió a la pàgina de l'empresa",
    signInAgain:
      "Torna a iniciar sessió: l'empresa ja no accepta la teva sessió",
    giveWrite: "Dona permís de canvis, si vols el canvi",
    giveAccess: (scopes) =>
      scopes.length
        ? `Dona accés a ${listIn("ca", scopes)}, només lectura, per continuar`
        : "Dona l'accés que necessita la teva petició, només lectura, per continuar",
    signIn: "Inicia sessió, només lectura, per continuar",
    goOn: "Digues si continuo amb la teva petició",
    invitation: "Respon la invitació a parlar-hi directament",
    signOut: "Digues si tanco la sessió",
    remove: "Digues si la trec de la conversa",
    swap: "Digues si trec una empresa per fer lloc a una altra",
    which: "Digues per a quina empresa és la teva petició",
    connect: "Digues si la connecto i continuo",
    together: "Digues si miro també a una altra empresa",
  },
  fr: {
    proposal: nounWith(
      {
        transfer: "le virement",
        payment: "le paiement",
        change: "la modification",
      },
      "de",
    ),
    approve: (what) => `Approuvez ou refusez ${what}`,
    check: (what) =>
      `Vérifiez ${what} que vous avez approuvé : son résultat est inconnu`,
    finishSignIn: "Terminez la connexion sur la page de l'entreprise",
    signInAgain:
      "Reconnectez-vous : l'entreprise n'accepte plus votre connexion",
    giveWrite:
      "Donnez l'autorisation de modifier, si vous voulez la modification",
    giveAccess: (scopes) =>
      scopes.length
        ? `Donnez l'accès à ${listIn("fr", scopes)}, en lecture seule, pour continuer`
        : "Donnez l'accès dont votre demande a besoin, en lecture seule, pour continuer",
    signIn: "Connectez-vous, en lecture seule, pour continuer",
    goOn: "Dites s'il faut poursuivre votre demande",
    invitation: "Répondez à l'invitation à lui parler directement",
    signOut: "Dites s'il faut vous déconnecter",
    remove: "Dites s'il faut la retirer de la conversation",
    swap: "Dites s'il faut retirer une entreprise pour en ajouter une autre",
    which: "Dites pour quelle entreprise est votre demande",
    connect: "Dites s'il faut la connecter et continuer",
    together: "Dites s'il faut regarder aussi chez une autre entreprise",
  },
};
