/**
 * The playground's own words around a conversation, in each language the
 * agent speaks (`@poppy-lab/pap-agent/language`): the transcript's labels,
 * the Companies bar, the cards' frame, the inbox, the guide, the composer
 * and the page's error lines. A page in a conversation says them in that
 * conversation's language (`run.language`, which every answer, reload and
 * sign-in response carries as `language`); everything else on the site
 * stays English.
 *
 * The agent's own lines, which the server says too, are in
 * `@poppy-lab/pap-agent/lines`; these are the page's alone. Facts in them
 * (a Company's name, an amount, a time) are filled in by code, exactly, and
 * a Company's own words are never translated. The Inspector stays English:
 * it shows the protocol as it is sent.
 *
 * Plain data and no I/O, like the agent's lines.
 */
import { agentName } from "@poppy-lab/pap-agent/agent";
import type { AgentStep } from "@poppy-lab/pap-agent/agent-steps";
import { httpStatus, protocolEvent } from "@poppy-lab/pap-agent/protocol-log";
import { listIn, quoteIn, type Language } from "@poppy-lab/pap-agent/language";
import { declinedReason } from "@poppy-lab/pap-agent/operation-presentation";

type Line<P> = Record<Language, (p: P) => string>;
const line = <P = Record<string, never>>(l: Line<P>): Line<P> => l;

type Name = { name: string };
type Count = { count: number };
/** A time, already written for the language (`whenIn`). */
type When = { when?: string | undefined };

/** The agent's name, which is configuration (`lib/agent-name.ts`). */
const agent = () => agentName();

/** The locale each language writes dates and times with. */
export const LOCALES: Record<Language, string> = {
  en: "en-GB",
  es: "es-ES",
  ca: "ca-ES",
  fr: "fr-FR",
};

const at = (p: When) => (p.when ? ` · ${p.when}` : "");

export const PAGE_LINES = {
  // ── The conversation's heading ─────────────────────────────────────
  conversation: line({
    en: () => "Conversation",
    es: () => "Conversación",
    ca: () => "Conversa",
    fr: () => "Conversation",
  }),
  chatLabel: line({
    en: () => "Chat",
    es: () => "Chat",
    ca: () => "Xat",
    fr: () => "Discussion",
  }),
  messagesLabel: line({
    en: () => "Messages",
    es: () => "Mensajes",
    ca: () => "Missatges",
    fr: () => "Messages",
  }),
  /** Always in the heading: nothing in the lab is real. */
  testEnvironment: line({
    en: () => "Test environment · nothing is real",
    es: () => "Entorno de prueba · nada es real",
    ca: () => "Entorn de prova · res no és real",
    fr: () => "Environnement de test · rien n'est réel",
  }),
  endedReadOnly: line({
    en: () => "Ended · read-only",
    es: () => "Terminada · solo lectura",
    ca: () => "Acabada · només lectura",
    fr: () => "Terminée · lecture seule",
  }),
  accountsConnected: line<Count>({
    en: (p) => `${p.count} accounts connected`,
    es: (p) => `${p.count} cuentas conectadas`,
    ca: (p) => `${p.count} comptes connectats`,
    fr: (p) => `${p.count} comptes connectés`,
  }),
  accountConnected: line({
    en: () => "Account connected",
    es: () => "Cuenta conectada",
    ca: () => "Compte connectat",
    fr: () => "Compte connecté",
  }),
  publicAccess: line({
    en: () => "Public access",
    es: () => "Acceso público",
    ca: () => "Accés públic",
    fr: () => "Accès public",
  }),
  newConversation: line({
    en: () => "New conversation",
    es: () => "Nueva conversación",
    ca: () => "Conversa nova",
    fr: () => "Nouvelle conversation",
  }),

  // ── Before the first message ───────────────────────────────────────
  pickToStart: line({
    en: () => "Pick a company to start",
    es: () => "Elige una empresa para empezar",
    ca: () => "Tria una empresa per començar",
    fr: () => "Choisissez une entreprise pour commencer",
  }),
  fictional: line({
    en: () => "They are fictional. Nothing is charged, shipped or moved.",
    es: () => "Son ficticias. No se cobra, envía ni mueve nada.",
    ca: () => "Són fictícies. No es cobra, s'envia ni es mou res.",
    fr: () => "Elles sont fictives. Rien n'est facturé, expédié ni déplacé.",
  }),
  whatToAsk: line({
    en: () => "What would you like to ask?",
    es: () => "¿Qué quieres preguntar?",
    ca: () => "Què vols preguntar?",
    fr: () => "Que voulez-vous demander ?",
  }),
  askAboutAccount: line({
    en: () => `Ask ${agent()} about your account.`,
    es: () => `Pregunta a ${agent()} por tu cuenta.`,
    ca: () => `Pregunta a ${agent()} pel teu compte.`,
    fr: () => `Interrogez ${agent()} sur votre compte.`,
  }),
  signInToAsk: line({
    en: () => "Sign in to ask about your account.",
    es: () => "Inicia sesión para preguntar por tu cuenta.",
    ca: () => "Inicia sessió per preguntar pel teu compte.",
    fr: () => "Connectez-vous pour poser des questions sur votre compte.",
  }),
  /** A lab Company's kind of business, on its card. */
  sector: line<{ sector: string }>({
    en: (p) => p.sector,
    es: (p) => SECTORS[p.sector]?.es ?? p.sector,
    ca: (p) => SECTORS[p.sector]?.ca ?? p.sector,
    fr: (p) => SECTORS[p.sector]?.fr ?? p.sector,
  }),

  // ── A message's label ──────────────────────────────────────────────
  you: line({
    en: () => "You",
    es: () => "Tú",
    ca: () => "Tu",
    fr: () => "Vous",
  }),
  youTo: line<Name>({
    en: (p) => `You → ${p.name}`,
    es: (p) => `Tú → ${p.name}`,
    ca: (p) => `Tu → ${p.name}`,
    fr: (p) => `Vous → ${p.name}`,
  }),
  theCompany: line({
    en: () => "the Company",
    es: () => "la empresa",
    ca: () => "l'empresa",
    fr: () => "l'entreprise",
  }),
  error: line({
    en: () => "Error",
    es: () => "Error",
    ca: () => "Error",
    fr: () => "Erreur",
  }),
  /** An answer demo mode's guided examples wrote, with no model. */
  demo: line({
    en: () => "Protocol demo",
    es: () => "Demo del protocolo",
    ca: () => "Demo del protocol",
    fr: () => "Démo du protocole",
  }),
  companyContent: line({
    en: () => "Company content",
    es: () => "Contenido de la empresa",
    ca: () => "Contingut de l'empresa",
    fr: () => "Contenu de l'entreprise",
  }),
  /** The fold over a Company's own words that a model's answer was made from. */
  originalReply: line<Name>({
    en: (p) => `See ${p.name}'s original reply`,
    es: (p) => `Ver respuesta original de ${p.name}`,
    ca: (p) => `Veure la resposta original de ${p.name}`,
    fr: (p) => `Voir la réponse d'origine de ${p.name}`,
  }),
  directBadge: line({
    en: () => `Direct, without ${agent()}`,
    es: () => `Directo, sin ${agent()}`,
    ca: () => `Directe, sense ${agent()}`,
    fr: () => `Direct, sans ${agent()}`,
  }),
  /** The Company's exact answer, behind a disclosure. */
  data: line({
    en: () => "Data",
    es: () => "Datos",
    ca: () => "Dades",
    fr: () => "Données",
  }),
  tryAgain: line({
    en: () => "Try again",
    es: () => "Reintentar",
    ca: () => "Torna-ho a provar",
    fr: () => "Réessayer",
  }),
  remove: line({
    en: () => "Remove",
    es: () => "Quitar",
    ca: () => "Treu",
    fr: () => "Retirer",
  }),
  workingOnIt: line({
    en: () => "Working on it…",
    es: () => "Trabajando en ello…",
    ca: () => "Hi estic treballant…",
    fr: () => "Je m'en occupe…",
  }),

  // ── What the agent did in a turn ───────────────────────────────────
  whatAgentDid: line<Count>({
    en: (p) =>
      `What ${agent()} did · ${p.count} ${p.count === 1 ? "step" : "steps"}`,
    es: (p) =>
      `Qué hizo ${agent()} · ${p.count} ${p.count === 1 ? "paso" : "pasos"}`,
    ca: (p) =>
      `Què ha fet ${agent()} · ${p.count} ${p.count === 1 ? "pas" : "passos"}`,
    fr: (p) =>
      `Ce qu'a fait ${agent()} · ${p.count} ${p.count === 1 ? "étape" : "étapes"}`,
  }),
  stepWaiting: line({
    en: () => "waiting for you",
    es: () => "te espera",
    ca: () => "t'espera",
    fr: () => "vous attend",
  }),
  stepFailed: line({
    en: () => "failed",
    es: () => "falló",
    ca: () => "ha fallat",
    fr: () => "échec",
  }),
  stepHow: line<{ how: AgentStep["how"] }>({
    en: (p) => p.how,
    es: (p) =>
      ({
        API: "API",
        "Company's agent": "agente de la empresa",
        "sign-in": "inicio de sesión",
        setup: "preparación",
      })[p.how],
    ca: (p) =>
      ({
        API: "API",
        "Company's agent": "agent de l'empresa",
        "sign-in": "inici de sessió",
        setup: "preparació",
      })[p.how],
    fr: (p) =>
      ({
        API: "API",
        "Company's agent": "agent de l'entreprise",
        "sign-in": "connexion",
        setup: "préparation",
      })[p.how],
  }),
  stepAccess: line<{ access: NonNullable<AgentStep["access"]> }>({
    en: (p) => p.access,
    es: (p) => (p.access === "view" ? "ver" : "ver y cambiar"),
    ca: (p) => (p.access === "view" ? "veure" : "veure i canviar"),
    fr: (p) => (p.access === "view" ? "lecture" : "lecture et modification"),
  }),
  stepRead: line<{ url: string }>({
    en: (p) => `Read ${p.url}`,
    es: (p) => `Leyó ${p.url}`,
    ca: (p) => `Ha llegit ${p.url}`,
    fr: (p) => `A lu ${p.url}`,
  }),
  stepReadSent: line<{ url: string }>({
    en: (p) => `Sent a read request to ${p.url}`,
    es: (p) => `Envió una petición de lectura a ${p.url}`,
    ca: (p) => `Ha enviat una petició de lectura a ${p.url}`,
    fr: (p) => `A envoyé une requête de lecture à ${p.url}`,
  }),
  stepRequestFailed: line<{ url: string; status?: string }>({
    en: (p) => `Request to ${p.url} failed${p.status ? ` (${p.status})` : ""}`,
    es: (p) =>
      `La petición a ${p.url} falló${p.status ? ` (${p.status})` : ""}`,
    ca: (p) =>
      `La petició a ${p.url} ha fallat${p.status ? ` (${p.status})` : ""}`,
    fr: (p) =>
      `La requête à ${p.url} a échoué${p.status ? ` (${p.status})` : ""}`,
  }),
  stepSent: line<{ url: string }>({
    en: (p) => `Sent a request to ${p.url}`,
    es: (p) => `Envió una petición a ${p.url}`,
    ca: (p) => `Ha enviat una petició a ${p.url}`,
    fr: (p) => `A envoyé une requête à ${p.url}`,
  }),
  stepUnsent: line<{ url: string; why: string }>({
    en: (p) => `Did not send a request to ${p.url} (${p.why})`,
    es: (p) => `No envió ninguna petición a ${p.url} (${p.why})`,
    ca: (p) => `No ha enviat cap petició a ${p.url} (${p.why})`,
    fr: (p) => `N'a pas envoyé de requête à ${p.url} (${p.why})`,
  }),
  unsentWhy: line<{ why: "signin" | "permission" | "notAsked" }>({
    en: (p) =>
      ({
        signin: "sign-in needed",
        permission: "permission not granted",
        notAsked: "the user's request wasn't asked of this Company",
      })[p.why],
    es: (p) =>
      ({
        signin: "hace falta iniciar sesión",
        permission: "permiso no concedido",
        notAsked: "tu petición no era para esta empresa",
      })[p.why],
    ca: (p) =>
      ({
        signin: "cal iniciar sessió",
        permission: "permís no concedit",
        notAsked: "la teva petició no era per a aquesta empresa",
      })[p.why],
    fr: (p) =>
      ({
        signin: "connexion nécessaire",
        permission: "autorisation non accordée",
        notAsked: "votre demande ne concernait pas cette entreprise",
      })[p.why],
  }),
  stepRefused: line<{ url: string; status: string }>({
    en: (p) => `The Company refused the request to ${p.url} (${p.status})`,
    es: (p) => `La empresa rechazó la petición a ${p.url} (${p.status})`,
    ca: (p) => `L'empresa ha rebutjat la petició a ${p.url} (${p.status})`,
    fr: (p) => `L'entreprise a refusé la requête à ${p.url} (${p.status})`,
  }),
  stepUsed: line<{ tool: string }>({
    en: (p) => `Used ${p.tool}`,
    es: (p) => `Usó ${p.tool}`,
    ca: (p) => `Ha fet servir ${p.tool}`,
    fr: (p) => `A utilisé ${p.tool}`,
  }),
  stepTalked: line({
    en: () => "Talked to the Company's own agent",
    es: () => "Habló con el agente de la propia empresa",
    ca: () => "Ha parlat amb l'agent de la mateixa empresa",
    fr: () => "A parlé à l'agent de l'entreprise",
  }),
  stepAskedApproval: line({
    en: () => "Asked for your approval; nothing was done yet",
    es: () => "Pidió tu aprobación; aún no se ha hecho nada",
    ca: () => "Ha demanat la teva aprovació; encara no s'ha fet res",
    fr: () => "A demandé votre approbation ; rien n'a encore été fait",
  }),
  stepHandoff: line({
    en: () => "Asked the Company to hand the conversation to a person",
    es: () => "Pidió a la empresa que pasara la conversación a una persona",
    ca: () => "Ha demanat a l'empresa que passés la conversa a una persona",
    fr: () =>
      "A demandé à l'entreprise de passer la conversation à une personne",
  }),
  stepSession: line<{ signedIn: boolean }>({
    en: (p) =>
      `Started a Poppy Session, ${p.signedIn ? "signed in" : "signed out"}`,
    es: (p) =>
      `Abrió una Poppy Session, ${p.signedIn ? "con la sesión iniciada" : "sin iniciar sesión"}`,
    ca: (p) =>
      `Ha obert una Poppy Session, ${p.signedIn ? "amb la sessió iniciada" : "sense iniciar sessió"}`,
    fr: (p) =>
      `A ouvert une Poppy Session, ${p.signedIn ? "connecté" : "sans connexion"}`,
  }),
  stepFound: line<Count & { readOnly: boolean }>({
    en: (p) =>
      `Found ${p.count} ${p.readOnly ? "read-only" : "API"} tools at the Company`,
    es: (p) =>
      `Encontró ${p.count} herramientas ${p.readOnly ? "de solo lectura" : "de API"} en la empresa`,
    ca: (p) =>
      `Ha trobat ${p.count} eines ${p.readOnly ? "de només lectura" : "d'API"} a l'empresa`,
    fr: (p) =>
      `A trouvé ${p.count} outils ${p.readOnly ? "en lecture seule" : "d'API"} chez l'entreprise`,
  }),

  stepConnected: line<Name & { path: string }>({
    en: (p) => `Connected to ${p.name} · discovery read at ${p.path}`,
    es: (p) => `Conectó con ${p.name} · descubrimiento leído en ${p.path}`,
    ca: (p) => `Ha connectat amb ${p.name} · descobriment llegit a ${p.path}`,
    fr: (p) => `S'est connecté à ${p.name} · découverte lue à ${p.path}`,
  }),
  stepAgentAt: line<{ url: string }>({
    en: (p) => `Company Agent conversations at ${p.url}`,
    es: (p) => `Conversaciones con el agente de la empresa en ${p.url}`,
    ca: (p) => `Converses amb l'agent de l'empresa a ${p.url}`,
    fr: (p) => `Conversations avec l'agent de l'entreprise à ${p.url}`,
  }),
  stepNoTasks: line({
    en: () => "Tasks unavailable · carrying on as if none are excluded",
    es: () => "Tareas no disponibles · sigue como si no se excluyera ninguna",
    ca: () => "Tasques no disponibles · continua com si no se n'exclogués cap",
    fr: () => "Tâches indisponibles · poursuit comme si aucune n'était exclue",
  }),
  stepGrantRevoked: line({
    en: () => "Account grant revoked · Session signed out",
    es: () => "Permiso de la cuenta revocado · Session sin sesión iniciada",
    ca: () => "Permís del compte revocat · Session sense sessió iniciada",
    fr: () => "Autorisation du compte révoquée · Session déconnectée",
  }),
  stepAlreadyEnded: line<{ what: string }>({
    en: (p) => `${p.what} already ended · signed out`,
    es: (p) => `${p.what} ya había terminado · sin sesión iniciada`,
    ca: (p) => `${p.what} ja havia acabat · sense sessió iniciada`,
    fr: (p) => `${p.what} avait déjà pris fin · déconnecté`,
  }),

  // ── Talking with a Company directly ────────────────────────────────
  directLabel: line({
    en: () => "Direct conversation",
    es: () => "Conversación directa",
    ca: () => "Conversa directa",
    fr: () => "Conversation directe",
  }),
  /** `name` is set apart in bold where it stands. */
  directLive: line<Name>({
    en: (p) =>
      `You're talking with ${p.name} directly. What you type goes to them as your own words; ${agent()} isn't reading or answering.`,
    es: (p) =>
      `Estás hablando directamente con ${p.name}. Lo que escribes le llega con tus propias palabras; ${agent()} no lee ni responde.`,
    ca: (p) =>
      `Estàs parlant directament amb ${p.name}. El que escrius li arriba amb les teves paraules; ${agent()} no llegeix ni respon.`,
    fr: (p) =>
      `Vous parlez directement avec ${p.name}. Ce que vous écrivez lui parvient tel quel ; ${agent()} ne lit pas et ne répond pas.`,
  }),
  leaveDirect: line({
    en: () => `Leave and go back to ${agent()}`,
    es: () => `Salir y volver con ${agent()}`,
    ca: () => `Sortir i tornar amb ${agent()}`,
    fr: () => `Quitter et revenir à ${agent()}`,
  }),
  /** `name` is set apart in bold where it stands. */
  nextGoesTo: line<Name>({
    en: (p) =>
      `Your next message goes to ${p.name} directly, in your own words.`,
    es: (p) =>
      `Tu próximo mensaje va directamente a ${p.name}, con tus propias palabras.`,
    ca: (p) =>
      `El teu proper missatge va directament a ${p.name}, amb les teves paraules.`,
    fr: (p) =>
      `Votre prochain message va directement à ${p.name}, avec vos propres mots.`,
  }),
  cancel: line({
    en: () => "Cancel",
    es: () => "Cancelar",
    ca: () => "Cancel·la",
    fr: () => "Annuler",
  }),
  talkYourself: line<Name>({
    en: (p) => `Talk to ${p.name} yourself`,
    es: (p) => `Habla tú con ${p.name}`,
    ca: (p) => `Parla tu amb ${p.name}`,
    fr: (p) => `Parlez vous-même à ${p.name}`,
  }),

  // ── The composer ───────────────────────────────────────────────────
  messageLabel: line({
    en: () => "Message",
    es: () => "Mensaje",
    ca: () => "Missatge",
    fr: () => "Message",
  }),
  placeholderEnded: line({
    en: () => "This conversation has ended.",
    es: () => "Esta conversación ha terminado.",
    ca: () => "Aquesta conversa ha acabat.",
    fr: () => "Cette conversation est terminée.",
  }),
  placeholderTo: line<Name>({
    en: (p) => `Message ${p.name}…`,
    es: (p) => `Mensaje para ${p.name}…`,
    ca: (p) => `Missatge per a ${p.name}…`,
    fr: (p) => `Message à ${p.name}…`,
  }),
  placeholderAgent: line({
    en: () => `Ask ${agent()}…`,
    es: () => `Pregunta a ${agent()}…`,
    ca: () => `Pregunta a ${agent()}…`,
    fr: () => `Demandez à ${agent()}…`,
  }),
  send: line({
    en: () => "Send message",
    es: () => "Enviar mensaje",
    ca: () => "Envia el missatge",
    fr: () => "Envoyer le message",
  }),
  composerNote: line<{ instruction: boolean }>({
    en: (p) =>
      p.instruction
        ? "Your model · you approve every change unless your standing instruction covers it."
        : "Your model · human approval for every change.",
    es: (p) =>
      p.instruction
        ? "Tu modelo · apruebas cada cambio salvo los que cubre tu instrucción permanente."
        : "Tu modelo · aprobación humana para cada cambio.",
    ca: (p) =>
      p.instruction
        ? "El teu model · aproves cada canvi llevat dels que cobreix la teva instrucció permanent."
        : "El teu model · aprovació humana per a cada canvi.",
    fr: (p) =>
      p.instruction
        ? "Votre modèle · vous approuvez chaque modification, sauf celles que couvre votre instruction permanente."
        : "Votre modèle · approbation humaine pour chaque modification.",
  }),
  keys: line({
    en: () => "Enter to send · Shift + Enter for a new line",
    es: () => "Intro para enviar · Mayús + Intro para una línea nueva",
    ca: () => "Retorn per enviar · Maj + Retorn per a una línia nova",
    fr: () => "Entrée pour envoyer · Maj + Entrée pour une nouvelle ligne",
  }),
  endedNote: line<When>({
    en: (p) =>
      `This conversation has ended and is read-only${p.when ? `, kept until ${p.when}` : ""}. Connect again to start a new one.`,
    es: (p) =>
      `Esta conversación ha terminado y es de solo lectura${p.when ? `; se guarda hasta el ${p.when}` : ""}. Conecta de nuevo para empezar otra.`,
    ca: (p) =>
      `Aquesta conversa ha acabat i és només de lectura${p.when ? `; es guarda fins al ${p.when}` : ""}. Torna a connectar per començar-ne una altra.`,
    fr: (p) =>
      `Cette conversation est terminée et en lecture seule${p.when ? `, conservée jusqu'au ${p.when}` : ""}. Reconnectez-vous pour en commencer une autre.`,
  }),

  // ── What waits for the person ──────────────────────────────────────
  waitingCount: line<Count>({
    en: (p) => `${p.count} waiting`,
    es: (p) => `${p.count} pendiente${p.count === 1 ? "" : "s"}`,
    ca: (p) => `${p.count} pendent${p.count === 1 ? "" : "s"}`,
    fr: (p) => `${p.count} en attente`,
  }),
  waitingForYouCount: line<Count>({
    en: (p) => `${p.count} waiting for you`,
    es: (p) => `${p.count} pendiente${p.count === 1 ? "" : "s"} para ti`,
    ca: (p) => `${p.count} pendent${p.count === 1 ? "" : "s"} per a tu`,
    fr: (p) => `${p.count} en attente pour vous`,
  }),
  inboxTitle: line({
    en: () => "Waiting for you",
    es: () => "Pendiente de ti",
    ca: () => "Pendent de tu",
    fr: () => "En attente de vous",
  }),
  close: line({
    en: () => "Close",
    es: () => "Cerrar",
    ca: () => "Tanca",
    fr: () => "Fermer",
  }),
  expires: line<When>({
    en: (p) => `Expires ${p.when}`,
    es: (p) => `Caduca ${p.when}`,
    ca: (p) => `Caduca ${p.when}`,
    fr: (p) => `Expire ${p.when}`,
  }),
  inAnotherConversation: line({
    en: () => "In another conversation",
    es: () => "En otra conversación",
    ca: () => "En una altra conversa",
    fr: () => "Dans une autre conversation",
  }),
  untilYouAnswer: line({
    en: () => "Until you answer",
    es: () => "Hasta que respondas",
    ca: () => "Fins que responguis",
    fr: () => "Jusqu'à votre réponse",
  }),
  inboxInvitation: line({
    en: () => "Answer the invitation to talk with it directly",
    es: () => "Responde a la invitación a hablar directamente",
    ca: () => "Respon la invitació a parlar-hi directament",
    fr: () => "Répondez à l'invitation à lui parler directement",
  }),
  inboxExtension: line({
    en: () => "Sign in again to share what you turned on",
    es: () => "Vuelve a iniciar sesión para compartir lo que activaste",
    ca: () => "Torna a iniciar sessió per compartir el que has activat",
    fr: () => "Reconnectez-vous pour partager ce que vous avez activé",
  }),

  // ── The Companies bar ──────────────────────────────────────────────
  companiesLabel: line({
    en: () => "Companies in this conversation",
    es: () => "Empresas de esta conversación",
    ca: () => "Empreses d'aquesta conversa",
    fr: () => "Entreprises de cette conversation",
  }),
  ended: line({
    en: () => "Ended",
    es: () => "Terminada",
    ca: () => "Acabada",
    fr: () => "Terminée",
  }),
  connecting: line({
    en: () => "Connecting…",
    es: () => "Conectando…",
    ca: () => "Connectant…",
    fr: () => "Connexion…",
  }),
  noCompanyYet: line({
    en: () => "No company yet",
    es: () => "Aún no hay ninguna empresa",
    ca: () => "Encara no hi ha cap empresa",
    fr: () => "Pas encore d'entreprise",
  }),
  addCompany: line({
    en: () => "Add a company",
    es: () => "Añadir una empresa",
    ca: () => "Afegeix una empresa",
    fr: () => "Ajouter une entreprise",
  }),
  inspectConnection: line({
    en: () => "Inspect connection",
    es: () => "Inspeccionar la conexión",
    ca: () => "Inspecciona la connexió",
    fr: () => "Inspecter la connexion",
  }),
  /** What discovery found there, after its domain. */
  foundApis: line<Count>({
    en: (p) => `${p.count} ${p.count === 1 ? "API" : "APIs"}`,
    es: (p) => `${p.count} ${p.count === 1 ? "API" : "API"}`,
    ca: (p) => `${p.count} ${p.count === 1 ? "API" : "API"}`,
    fr: (p) => `${p.count} ${p.count === 1 ? "API" : "API"}`,
  }),
  foundAgent: line({
    en: () => "Company agent",
    es: () => "agente de la empresa",
    ca: () => "agent de l'empresa",
    fr: () => "agent de l'entreprise",
  }),
  noAgentSignIn: line<Name>({
    en: (p) =>
      `${p.name} doesn’t offer sign-in to agents, so ${agent()} can only ask its public questions.`,
    es: (p) =>
      `${p.name} no ofrece inicio de sesión a agentes, así que ${agent()} solo puede hacerle preguntas públicas.`,
    ca: (p) =>
      `${p.name} no ofereix inici de sessió als agents, així que ${agent()} només li pot fer preguntes públiques.`,
    fr: (p) =>
      `${p.name} ne propose pas de connexion aux agents, donc ${agent()} ne peut lui poser que des questions publiques.`,
  }),
  removeQuestion: line<Name>({
    en: (p) => `Remove ${p.name} from this conversation?`,
    es: (p) => `¿Quitar ${p.name} de esta conversación?`,
    ca: (p) => `Vols treure ${p.name} d'aquesta conversa?`,
    fr: (p) => `Retirer ${p.name} de cette conversation ?`,
  }),
  keepIt: line({
    en: () => "Keep it",
    es: () => "Mantenerla",
    ca: () => "Mantén-la",
    fr: () => "La garder",
  }),
  removeFromConversation: line({
    en: () => "Remove from this conversation",
    es: () => "Quitar de esta conversación",
    ca: () => "Treu d'aquesta conversa",
    fr: () => "Retirer de cette conversation",
  }),
  atMost: line<{ most: number }>({
    en: (p) =>
      `A conversation works with at most ${p.most} companies. Remove one to add another.`,
    es: (p) =>
      `Una conversación funciona con ${p.most} empresas como máximo. Quita una para añadir otra.`,
    ca: (p) =>
      `Una conversa funciona amb ${p.most} empreses com a màxim. Treu-ne una per afegir-ne una altra.`,
    fr: (p) =>
      `Une conversation fonctionne avec ${p.most} entreprises au plus. Retirez-en une pour en ajouter une autre.`,
  }),
  addKeeps: line({
    en: () =>
      `${agent()} keeps what this conversation holds; the company you add starts signed out.`,
    es: () =>
      `${agent()} conserva lo que tiene esta conversación; la empresa que añadas empieza sin sesión iniciada.`,
    ca: () =>
      `${agent()} conserva el que té aquesta conversa; l'empresa que afegeixis comença sense sessió iniciada.`,
    fr: () =>
      `${agent()} garde ce que contient cette conversation ; l'entreprise que vous ajoutez commence sans connexion.`,
  }),
  pickForConversation: line({
    en: () => "Pick a company for this conversation.",
    es: () => "Elige una empresa para esta conversación.",
    ca: () => "Tria una empresa per a aquesta conversa.",
    fr: () => "Choisissez une entreprise pour cette conversation.",
  }),
  useAnotherAddress: line({
    en: () => "Use another address",
    es: () => "Usar otra dirección",
    ca: () => "Fes servir una altra adreça",
    fr: () => "Utiliser une autre adresse",
  }),
  removed: line<Name>({
    en: (p) => `${p.name} was removed from this conversation.`,
    es: (p) => `${p.name} se ha quitado de esta conversación.`,
    ca: (p) => `${p.name} s'ha tret d'aquesta conversa.`,
    fr: (p) => `${p.name} a été retirée de cette conversation.`,
  }),
  couldntRemove: line<Name>({
    en: (p) => `${p.name} couldn't be removed. Nothing was changed; try again.`,
    es: (p) =>
      `No se ha podido quitar ${p.name}. No ha cambiado nada; inténtalo de nuevo.`,
    ca: (p) =>
      `No s'ha pogut treure ${p.name}. No ha canviat res; torna-ho a provar.`,
    fr: (p) =>
      `${p.name} n'a pas pu être retirée. Rien n'a changé ; réessayez.`,
  }),

  // ── A Company's state, and what removing it takes ──────────────────
  stateSigningIn: line({
    en: () => "Sign-in under way",
    es: () => "Inicio de sesión en curso",
    ca: () => "Inici de sessió en curs",
    fr: () => "Connexion en cours",
  }),
  stateAccessLost: line({
    en: () => "Access lost",
    es: () => "Acceso perdido",
    ca: () => "Accés perdut",
    fr: () => "Accès perdu",
  }),
  stateSignedIn: line<{ write: boolean }>({
    en: (p) => `Signed in · ${p.write ? "can propose changes" : "read only"}`,
    es: (p) =>
      `Sesión iniciada · ${p.write ? "puede proponer cambios" : "solo lectura"}`,
    ca: (p) =>
      `Sessió iniciada · ${p.write ? "pot proposar canvis" : "només lectura"}`,
    fr: (p) =>
      `Connecté · ${p.write ? "peut proposer des modifications" : "lecture seule"}`,
  }),
  lossAccess: line<Name>({
    en: (p) =>
      `That revokes the access you gave ${agent()} at ${p.name}, and what ${agent()} read with your account there no longer shows.`,
    es: (p) =>
      `Eso revoca el acceso que diste a ${agent()} en ${p.name}, y lo que ${agent()} leyó con tu cuenta allí deja de mostrarse.`,
    ca: (p) =>
      `Això revoca l'accés que vas donar a ${agent()} a ${p.name}, i el que ${agent()} hi va llegir amb el teu compte deixa de mostrar-se.`,
    fr: (p) =>
      `Cela révoque l'accès que vous avez donné à ${agent()} chez ${p.name}, et ce qu'${agent()} y a lu avec votre compte ne s'affiche plus.`,
  }),
  lossProposals: line<Count>({
    en: (p) =>
      p.count === 1
        ? "The proposal that waits for your approval goes too; nothing in it was approved."
        : `The ${p.count} proposals that wait for your approval go too; nothing in them was approved.`,
    es: (p) =>
      p.count === 1
        ? "También se va la propuesta que espera tu aprobación; no se aprobó nada de ella."
        : `También se van las ${p.count} propuestas que esperan tu aprobación; no se aprobó nada de ellas.`,
    ca: (p) =>
      p.count === 1
        ? "També se'n va la proposta que espera la teva aprovació; no se n'ha aprovat res."
        : `També se'n van les ${p.count} propostes que esperen la teva aprovació; no se n'ha aprovat res.`,
    fr: (p) =>
      p.count === 1
        ? "La proposition qui attend votre approbation part aussi ; rien n'y a été approuvé."
        : `Les ${p.count} propositions qui attendent votre approbation partent aussi ; rien n'y a été approuvé.`,
  }),

  // ── A Company's account row ────────────────────────────────────────
  accessNow: line<{ write: boolean; scopes: string }>({
    en: (p) =>
      `${p.write ? "Reading and change proposals" : "Read-only access"} · ${p.scopes}`,
    es: (p) =>
      `${p.write ? "Lectura y propuestas de cambios" : "Acceso de solo lectura"} · ${p.scopes}`,
    ca: (p) =>
      `${p.write ? "Lectura i propostes de canvis" : "Accés de només lectura"} · ${p.scopes}`,
    fr: (p) =>
      `${p.write ? "Lecture et propositions de modification" : "Accès en lecture seule"} · ${p.scopes}`,
  }),
  finishInTab: line<Name>({
    en: (p) => `Finish sign-in in the ${p.name} tab.`,
    es: (p) => `Termina de iniciar sesión en la pestaña de ${p.name}.`,
    ca: (p) => `Acaba d'iniciar sessió a la pestanya de ${p.name}.`,
    fr: (p) => `Terminez la connexion dans l'onglet de ${p.name}.`,
  }),
  askedInChat: line({
    en: () =>
      `${agent()} asks about this in the chat: answer “yes” there, or press the button · only connect accounts you trust`,
    es: () =>
      `${agent()} lo pregunta en el chat: responde «sí» allí o pulsa el botón · conecta solo cuentas en las que confíes`,
    ca: () =>
      `${agent()} ho pregunta al xat: respon «sí» allà o prem el botó · connecta només comptes en què confiïs`,
    fr: () =>
      `${agent()} le demande dans la discussion : répondez « oui » ou appuyez sur le bouton · ne connectez que des comptes de confiance`,
  }),
  accessOptional: line({
    en: () => "Account access is optional · only connect accounts you trust",
    es: () =>
      "El acceso a la cuenta es opcional · conecta solo cuentas en las que confíes",
    ca: () =>
      "L'accés al compte és opcional · connecta només comptes en què confiïs",
    fr: () =>
      "L'accès au compte est facultatif · ne connectez que des comptes de confiance",
  }),
  useExtension: line<{ label: string }>({
    en: (p) => `Use ${p.label}`,
    es: (p) => `Usar ${p.label}`,
    ca: (p) => `Fes servir ${p.label}`,
    fr: (p) => `Utiliser ${p.label}`,
  }),
  extensionTools: line<{ shape: string; name: string }>({
    en: (p) =>
      `${p.shape} read tools (${p.name} v1). Changing it starts a new Session.`,
    es: (p) =>
      `Herramientas de lectura ${p.shape} (${p.name} v1). Cambiarlo abre una Session nueva.`,
    ca: (p) =>
      `Eines de lectura ${p.shape} (${p.name} v1). Canviar-ho obre una Session nova.`,
    fr: (p) =>
      `Outils de lecture ${p.shape} (${p.name} v1). Le changer ouvre une nouvelle Session.`,
  }),
  extensionNotShared: line<Name & { label: string }>({
    en: (p) =>
      `Use ${p.label} is on, and your sign-in at ${p.name} doesn't share it yet.`,
    es: (p) =>
      `Usar ${p.label} está activado, y tu sesión en ${p.name} aún no lo comparte.`,
    ca: (p) =>
      `Fes servir ${p.label} està activat, i la teva sessió a ${p.name} encara no ho comparteix.`,
    fr: (p) =>
      `Utiliser ${p.label} est activé, et votre connexion à ${p.name} ne le partage pas encore.`,
  }),
  grantRevoked: line<Name & { grant: "fdx" | "espi" }>({
    en: (p) =>
      p.grant === "fdx"
        ? `FDX consent revoked. ${p.name} ended the grant and its tokens, and ${p.name} is signed out in this conversation.`
        : `ESPI access revoked. ${p.name} ended the authorization, its subscription and its tokens, and ${p.name} is signed out in this conversation.`,
    es: (p) =>
      p.grant === "fdx"
        ? `Consentimiento FDX revocado. ${p.name} ha cerrado el permiso y sus tokens, y ${p.name} queda sin sesión en esta conversación.`
        : `Acceso ESPI revocado. ${p.name} ha cerrado la autorización, su suscripción y sus tokens, y ${p.name} queda sin sesión en esta conversación.`,
    ca: (p) =>
      p.grant === "fdx"
        ? `Consentiment FDX revocat. ${p.name} ha tancat el permís i els seus tokens, i ${p.name} queda sense sessió en aquesta conversa.`
        : `Accés ESPI revocat. ${p.name} ha tancat l'autorització, la subscripció i els tokens, i ${p.name} queda sense sessió en aquesta conversa.`,
    fr: (p) =>
      p.grant === "fdx"
        ? `Consentement FDX révoqué. ${p.name} a mis fin à l'autorisation et à ses jetons, et ${p.name} est déconnectée dans cette conversation.`
        : `Accès ESPI révoqué. ${p.name} a mis fin à l'autorisation, à son abonnement et à ses jetons, et ${p.name} est déconnectée dans cette conversation.`,
  }),
  grantEnded: line<Name & { grant: "fdx" | "espi" }>({
    en: (p) =>
      `This ${p.grant === "fdx" ? "FDX consent" : "ESPI authorization"} had already ended at ${p.name}. ${p.name} is signed out in this conversation.`,
    es: (p) =>
      `${p.grant === "fdx" ? "Este consentimiento FDX" : "Esta autorización ESPI"} ya había terminado en ${p.name}. ${p.name} queda sin sesión en esta conversación.`,
    ca: (p) =>
      `${p.grant === "fdx" ? "Aquest consentiment FDX" : "Aquesta autorització ESPI"} ja havia acabat a ${p.name}. ${p.name} queda sense sessió en aquesta conversa.`,
    fr: (p) =>
      `${p.grant === "fdx" ? "Ce consentement FDX" : "Cette autorisation ESPI"} avait déjà pris fin chez ${p.name}. ${p.name} est déconnectée dans cette conversation.`,
  }),
  grantAgain: line<{ grant: "fdx" | "espi" }>({
    en: (p) =>
      `Sign in again to share ${p.grant === "fdx" ? "accounts over FDX" : "meters over ESPI"}`,
    es: (p) =>
      `Vuelve a iniciar sesión para compartir ${p.grant === "fdx" ? "cuentas por FDX" : "contadores por ESPI"}`,
    ca: (p) =>
      `Torna a iniciar sessió per compartir ${p.grant === "fdx" ? "comptes per FDX" : "comptadors per ESPI"}`,
    fr: (p) =>
      `Reconnectez-vous pour partager ${p.grant === "fdx" ? "des comptes via FDX" : "des compteurs via ESPI"}`,
  }),
  signOut: line({
    en: () => "Sign out",
    es: () => "Cerrar sesión",
    ca: () => "Tanca la sessió",
    fr: () => "Se déconnecter",
  }),
  retrySignIn: line({
    en: () => "Retry sign-in",
    es: () => "Reintentar el inicio de sesión",
    ca: () => "Torna a provar d'iniciar sessió",
    fr: () => "Réessayer la connexion",
  }),
  permissionNote: line({
    en: () =>
      `This opens a new Company consent. Afterwards ${agent()} asks whether to go on with the request that waited for it; you will approve the change itself separately.`,
    es: () =>
      `Esto abre un nuevo consentimiento de la empresa. Después ${agent()} pregunta si sigue con la petición que lo esperaba; el cambio en sí lo apruebas aparte.`,
    ca: () =>
      `Això obre un nou consentiment de l'empresa. Després ${agent()} pregunta si continua amb la petició que l'esperava; el canvi l'aproves a part.`,
    fr: () =>
      `Cela ouvre un nouveau consentement de l'entreprise. Ensuite ${agent()} demande s'il faut poursuivre la demande qui l'attendait ; vous approuvez la modification elle-même à part.`,
  }),

  // ── The standing instruction ───────────────────────────────────────
  instruction: line<{ limit?: string | undefined; off?: boolean }>({
    en: (p) =>
      `Standing instruction · ${p.limit ? `up to ${p.limit}${p.off ? " · off" : ""}` : "none"}`,
    es: (p) =>
      `Instrucción permanente · ${p.limit ? `hasta ${p.limit}${p.off ? " · desactivada" : ""}` : "ninguna"}`,
    ca: (p) =>
      `Instrucció permanent · ${p.limit ? `fins a ${p.limit}${p.off ? " · desactivada" : ""}` : "cap"}`,
    fr: (p) =>
      `Instruction permanente · ${p.limit ? `jusqu'à ${p.limit}${p.off ? " · désactivée" : ""}` : "aucune"}`,
  }),
  /** A kept instruction that applies to no account signed in now. */
  instructionOff: line<{ limit: string; unconfirmed: boolean }>({
    en: (p) =>
      p.unconfirmed
        ? `This browser kept a limit of ${p.limit} here from before ${agent()} kept your instructions. It approves nothing until you confirm it for the account you're signed in with.`
        : `The limit of ${p.limit} was set for an account here that ${agent()} can't show this sign-in is for. It approves nothing until you confirm it for the account you're signed in with.`,
    es: (p) =>
      p.unconfirmed
        ? `Este navegador guardaba aquí un límite de ${p.limit} de antes de que ${agent()} guardara tus instrucciones. No aprueba nada hasta que lo confirmes para la cuenta con la que has iniciado sesión.`
        : `El límite de ${p.limit} se puso para una cuenta de aquí que ${agent()} no puede mostrar que sea la de este inicio de sesión. No aprueba nada hasta que lo confirmes para la cuenta con la que has iniciado sesión.`,
    ca: (p) =>
      p.unconfirmed
        ? `Aquest navegador hi guardava un límit de ${p.limit} d'abans que ${agent()} guardés les teves instruccions. No aprova res fins que el confirmis per al compte amb què has iniciat sessió.`
        : `El límit de ${p.limit} es va posar per a un compte d'aquí que ${agent()} no pot mostrar que sigui el d'aquest inici de sessió. No aprova res fins que el confirmis per al compte amb què has iniciat sessió.`,
    fr: (p) =>
      p.unconfirmed
        ? `Ce navigateur gardait ici une limite de ${p.limit} d'avant qu'${agent()} garde vos instructions. Elle n'approuve rien tant que vous ne la confirmez pas pour le compte avec lequel vous êtes connecté.`
        : `La limite de ${p.limit} a été donnée pour un compte d'ici dont ${agent()} ne peut pas montrer qu'il est celui de cette connexion. Elle n'approuve rien tant que vous ne la confirmez pas pour le compte avec lequel vous êtes connecté.`,
  }),
  instructionConfirm: line({
    en: () => "Confirm for this account",
    es: () => "Confirmar para esta cuenta",
    ca: () => "Confirma per a aquest compte",
    fr: () => "Confirmer pour ce compte",
  }),
  instructionNotSaved: line({
    en: () => "The instruction wasn't saved. Try again.",
    es: () => "La instrucción no se ha guardado. Vuelve a intentarlo.",
    ca: () => "La instrucció no s'ha desat. Torna-ho a provar.",
    fr: () => "L'instruction n'a pas été enregistrée. Réessayez.",
  }),
  instructionOn: line<{ limit: string }>({
    en: (p) =>
      `${agent()} approves exchanges here up to ${p.limit} without asking, and says so in the log each time. The limit is for the amount you pay or move. Any other amount over it (fees included), refunds, other currencies, terms ${agent()} can't read and anything that does not match its summary still come to you, and so does everything after 5 approvals an hour or three times the limit in total. A change left to you says why, here and on its card. It applies to the account you are signed in with now: after you sign out, or any sign-in here ${agent()} can't show is this account, it is off until you confirm it again.`,
    es: (p) =>
      `${agent()} aprueba aquí intercambios de hasta ${p.limit} sin preguntar, y lo anota en el registro cada vez. El límite es para el importe que pagas o mueves. Cualquier otro importe por encima (comisiones incluidas), los reembolsos, otras monedas, los términos que ${agent()} no puede leer y lo que no coincide con su resumen siguen llegándote, igual que todo lo que pase de 5 aprobaciones por hora o de tres veces el límite en total. Un cambio que queda para ti dice por qué, aquí y en su tarjeta. Vale para la cuenta con la que has iniciado sesión ahora: si cierras la sesión, o tras cualquier inicio de sesión aquí que ${agent()} no pueda mostrar que es esta cuenta, queda desactivada hasta que la vuelvas a confirmar.`,
    ca: (p) =>
      `${agent()} aprova aquí intercanvis de fins a ${p.limit} sense preguntar, i ho anota al registre cada vegada. El límit és per a l'import que pagues o mous. Qualsevol altre import per sobre (comissions incloses), els reemborsaments, altres monedes, els termes que ${agent()} no pot llegir i el que no coincideix amb el resum continuen arribant-te, igual que tot el que passi de 5 aprovacions per hora o de tres vegades el límit en total. Un canvi que queda per a tu diu per què, aquí i a la seva targeta. Val per al compte amb què has iniciat sessió ara: si tanques la sessió, o després de qualsevol inici de sessió aquí que ${agent()} no pugui mostrar que és aquest compte, queda desactivada fins que la tornis a confirmar.`,
    fr: (p) =>
      `${agent()} approuve ici les échanges jusqu'à ${p.limit} sans demander, et le note chaque fois dans le journal. La limite porte sur le montant que vous payez ou déplacez. Tout autre montant supérieur (frais compris), les remboursements, les autres devises, les conditions qu'${agent()} ne sait pas lire et ce qui ne correspond pas au résumé vous reviennent toujours, de même que tout ce qui dépasse 5 approbations par heure ou trois fois la limite au total. Une modification qui vous revient dit pourquoi, ici et sur sa carte. Elle vaut pour le compte avec lequel vous êtes connecté maintenant : si vous vous déconnectez, ou après toute connexion ici dont ${agent()} ne peut pas montrer qu'elle est de ce compte, elle est désactivée jusqu'à ce que vous la confirmiez à nouveau.`,
  }),
  instructionLimit: line<{ currency: string }>({
    en: (p) => `Approve exchanges up to (${p.currency})`,
    es: (p) => `Aprobar intercambios de hasta (${p.currency})`,
    ca: (p) => `Aprova intercanvis de fins a (${p.currency})`,
    fr: (p) => `Approuver les échanges jusqu'à (${p.currency})`,
  }),
  save: line({
    en: () => "Save",
    es: () => "Guardar",
    ca: () => "Desa",
    fr: () => "Enregistrer",
  }),
  instructionInvalid: line({
    en: () => "Enter an amount above 0, such as 20 or 14.50.",
    es: () => "Escribe un importe mayor que 0, como 20 o 14.50.",
    ca: () => "Escriu un import més gran que 0, com ara 20 o 14.50.",
    fr: () => "Saisissez un montant supérieur à 0, comme 20 ou 14.50.",
  }),
  instructionLedger: line({
    en: () => "Approved on this instruction, or left to you",
    es: () => "Aprobado con esta instrucción, o dejado para ti",
    ca: () => "Aprovat amb aquesta instrucció, o deixat per a tu",
    fr: () => "Approuvé selon cette instruction, ou laissé à vous",
  }),
  approvedByAgentShort: line({
    en: () => `Approved by ${agent()}`,
    es: () => `Aprobado por ${agent()}`,
    ca: () => `Aprovat per ${agent()}`,
    fr: () => `Approuvé par ${agent()}`,
  }),
  leftToYou: line<{ why: string }>({
    en: (p) => `Left to you: ${p.why}.`,
    es: (p) => `Queda para ti: ${p.why}.`,
    ca: (p) => `Queda per a tu: ${p.why}.`,
    fr: (p) => `Vous revient : ${p.why}.`,
  }),
  declinedLeftToYou: line({
    en: () => "Declined by the Company · left to you",
    es: () => "Rechazado por la empresa · queda para ti",
    ca: () => "Rebutjat per l'empresa · queda per a tu",
    fr: () => "Refusé par l'entreprise · vous revient",
  }),

  // ── A proposal's card ──────────────────────────────────────────────
  cardWaiting: line({
    en: () => "Waiting for you",
    es: () => "Espera tu decisión",
    ca: () => "Espera la teva decisió",
    fr: () => "Attend votre décision",
  }),
  cardExpired: line({
    en: () => "Expired",
    es: () => "Caducada",
    ca: () => "Caducada",
    fr: () => "Expirée",
  }),
  cardUnknown: line({
    en: () => "Outcome unknown",
    es: () => "Resultado desconocido",
    ca: () => "Resultat desconegut",
    fr: () => "Résultat inconnu",
  }),
  cardApprovedByAgent: line<When>({
    en: (p) => `Approved by ${agent()} on your standing instruction${at(p)}`,
    es: (p) =>
      `Aprobada por ${agent()} según tu instrucción permanente${at(p)}`,
    ca: (p) =>
      `Aprovada per ${agent()} segons la teva instrucció permanent${at(p)}`,
    fr: (p) =>
      `Approuvée par ${agent()} selon votre instruction permanente${at(p)}`,
  }),
  cardApprovedByYou: line<When>({
    en: (p) => `Approved by you${at(p)}`,
    es: (p) => `Aprobada por ti${at(p)}`,
    ca: (p) => `Aprovada per tu${at(p)}`,
    fr: (p) => `Approuvée par vous${at(p)}`,
  }),
  cardDoneByCompany: line({
    en: () => "Done by the Company",
    es: () => "Hecha por la empresa",
    ca: () => "Feta per l'empresa",
    fr: () => "Faite par l'entreprise",
  }),
  /** The User checked an unknown outcome: their word, not the Company's. */
  cardSaidDone: line({
    en: () => "Done, as you said",
    es: () => "Hecha, según dijiste",
    ca: () => "Feta, segons vas dir",
    fr: () => "Faite, selon vous",
  }),
  cardSaidNotDone: line({
    en: () => "Not done, as you said",
    es: () => "No hecha, según dijiste",
    ca: () => "No feta, segons vas dir",
    fr: () => "Non faite, selon vous",
  }),
  cardDeclinedByYou: line<When>({
    en: (p) => `Declined by you${at(p)}`,
    es: (p) => `Rechazada por ti${at(p)}`,
    ca: (p) => `Rebutjada per tu${at(p)}`,
    fr: (p) => `Refusée par vous${at(p)}`,
  }),
  cardDeclinedByCompany: line({
    en: () => "Declined by the Company",
    es: () => "Rechazada por la empresa",
    ca: () => "Rebutjada per l'empresa",
    fr: () => "Refusée par l'entreprise",
  }),
  cardNotApplied: line({
    en: () => "Not applied",
    es: () => "No aplicada",
    ca: () => "No aplicada",
    fr: () => "Non appliquée",
  }),
  cardReplaced: line({
    en: () => "Replaced by new terms",
    es: () => "Sustituida por términos nuevos",
    ca: () => "Substituïda per termes nous",
    fr: () => "Remplacée par de nouvelles conditions",
  }),
  cardExpires: line<When>({
    en: (p) => `expires ${p.when}`,
    es: (p) => `caduca ${p.when}`,
    ca: (p) => `caduca ${p.when}`,
    fr: (p) => `expire ${p.when}`,
  }),
  says: line<Name>({
    en: (p) => `${p.name} says:`,
    es: (p) => `${p.name} dice:`,
    ca: (p) => `${p.name} diu:`,
    fr: (p) => `${p.name} dit :`,
  }),
  before: line({
    en: () => "Before",
    es: () => "Antes",
    ca: () => "Abans",
    fr: () => "Avant",
  }),
  after: line({
    en: () => "After",
    es: () => "Después",
    ca: () => "Després",
    fr: () => "Après",
  }),
  noSummary: line<Name>({
    en: (p) =>
      `${p.name} sent no summary. Review its exact terms below before you approve.`,
    es: (p) =>
      `${p.name} no envió resumen. Revisa sus términos exactos abajo antes de aprobar.`,
    ca: (p) =>
      `${p.name} no ha enviat cap resum. Revisa'n els termes exactes a sota abans d'aprovar.`,
    fr: (p) =>
      `${p.name} n'a envoyé aucun résumé. Vérifiez ses conditions exactes ci-dessous avant d'approuver.`,
  }),
  summaryDiffers: line<Name>({
    en: (p) =>
      `Check before you approve: the terms and ${p.name}’s summary differ`,
    es: (p) =>
      `Revisa antes de aprobar: los términos y el resumen de ${p.name} no coinciden`,
    ca: (p) =>
      `Revisa abans d'aprovar: els termes i el resum de ${p.name} no coincideixen`,
    fr: (p) =>
      `Vérifiez avant d'approuver : les conditions et le résumé de ${p.name} diffèrent`,
  }),
  summaryAmount: line<{ amount: string }>({
    en: (p) =>
      `The summary mentions ${p.amount}, which is not one of the amounts in the terms.`,
    es: (p) =>
      `El resumen menciona ${p.amount}, que no es ninguno de los importes de los términos.`,
    ca: (p) =>
      `El resum esmenta ${p.amount}, que no és cap dels imports dels termes.`,
    fr: (p) =>
      `Le résumé mentionne ${p.amount}, qui ne figure pas parmi les montants des conditions.`,
  }),
  resultingDelivery: line({
    en: () => "Resulting delivery",
    es: () => "Entrega resultante",
    ca: () => "Entrega resultant",
    fr: () => "Livraison qui en résulte",
  }),
  orderItems: line({
    en: () => "Order items",
    es: () => "Artículos del pedido",
    ca: () => "Articles de la comanda",
    fr: () => "Articles de la commande",
  }),
  /** One of the money rows Juniper's and Lantern's terms have. */
  moneyRow: line<{ key: MoneyKey }>({
    en: (p) => MONEY[p.key][0],
    es: (p) => MONEY[p.key][1],
    ca: (p) => MONEY[p.key][2],
    fr: (p) => MONEY[p.key][3],
  }),
  /**
   * The headline amount's label: one of the fields an approval can be
   * about (`approvalTotal`), its English label otherwise.
   */
  amountLabel: line<{ key: string; text: string }>({
    en: (p) => p.text,
    es: (p) => AMOUNTS[p.key]?.es ?? p.text,
    ca: (p) => AMOUNTS[p.key]?.ca ?? p.text,
    fr: (p) => AMOUNTS[p.key]?.fr ?? p.text,
  }),
  /** Followed by the ledger reference, when the Company gave one. */
  ledgerAgent: line<Name & { rule?: string | undefined }>({
    en: (p) =>
      `Approved by ${agent()} on your standing instruction${p.rule ? ` (${p.rule})` : ""}, not by a tap. ${p.name} received approver “agent”`,
    es: (p) =>
      `Aprobada por ${agent()} según tu instrucción permanente${p.rule ? ` (${p.rule})` : ""}, no con un toque. ${p.name} recibió el aprobador «agent»`,
    ca: (p) =>
      `Aprovada per ${agent()} segons la teva instrucció permanent${p.rule ? ` (${p.rule})` : ""}, no amb un toc. ${p.name} va rebre l'aprovador «agent»`,
    fr: (p) =>
      `Approuvée par ${agent()} selon votre instruction permanente${p.rule ? ` (${p.rule})` : ""}, pas d'un geste. ${p.name} a reçu l'approbateur « agent »`,
  }),
  ledgerReference: line({
    en: () => "and ledger reference",
    es: () => "y la referencia de registro",
    ca: () => "i la referència de registre",
    fr: () => "et la référence de registre",
  }),
  allExactTerms: line({
    en: () => "All exact terms",
    es: () => "Todos los términos exactos",
    ca: () => "Tots els termes exactes",
    fr: () => "Toutes les conditions exactes",
  }),
  approvingCovers: line<When>({
    en: (p) => `Approving covers exactly these terms. They expire ${p.when}.`,
    es: (p) =>
      `Aprobar cubre exactamente estos términos. Caducan el ${p.when}.`,
    ca: (p) =>
      `Aprovar cobreix exactament aquests termes. Caduquen el ${p.when}.`,
    fr: (p) =>
      `Approuver couvre exactement ces conditions. Elles expirent le ${p.when}.`,
  }),
  uncertainNote: line({
    en: () =>
      "Your approval was sent but the result is unknown. Retrying sends the same approval; the Company performs it at most once. After checking with the Company, confirm the outcome on this card.",
    es: () =>
      "Tu aprobación se envió, pero el resultado es desconocido. Reintentar envía la misma aprobación; la empresa la ejecuta como mucho una vez. Después de comprobarlo con la empresa, confirma el resultado en esta tarjeta.",
    ca: () =>
      "La teva aprovació s'ha enviat, però el resultat és desconegut. Tornar-ho a provar envia la mateixa aprovació; l'empresa l'executa com a molt una vegada. Després de comprovar-ho amb l'empresa, confirma el resultat en aquesta targeta.",
    fr: () =>
      "Votre approbation a été envoyée, mais le résultat est inconnu. Réessayer envoie la même approbation ; l'entreprise l'exécute une fois au plus. Après avoir vérifié auprès de l'entreprise, confirmez le résultat sur cette carte.",
  }),
  /** The User's word on an approval with an unknown outcome (`settle`). */
  saidDone: line({
    en: () => "It was done",
    es: () => "Se hizo",
    ca: () => "Es va fer",
    fr: () => "C'est fait",
  }),
  saidNotDone: line({
    en: () => "It wasn't done",
    es: () => "No se hizo",
    ca: () => "No es va fer",
    fr: () => "Ce n'est pas fait",
  }),
  /** `reason` is the Company's own, quoted, and leads with a space. */
  agentDeclinedNote: line<Name & { reason: string }>({
    en: (p) =>
      `${p.name} declined the approval ${agent()} sent on your standing instruction, and did nothing.${p.reason} It's up to you now.`,
    es: (p) =>
      `${p.name} rechazó la aprobación que ${agent()} envió según tu instrucción permanente, y no hizo nada.${p.reason} Ahora decides tú.`,
    ca: (p) =>
      `${p.name} va rebutjar l'aprovació que ${agent()} va enviar segons la teva instrucció permanent, i no va fer res.${p.reason} Ara decideixes tu.`,
    fr: (p) =>
      `${p.name} a refusé l'approbation qu'${agent()} a envoyée selon votre instruction permanente, et n'a rien fait.${p.reason} C'est à vous de décider.`,
  }),
  agentSupersededNote: line<Name>({
    en: (p) =>
      `${p.name} answered the approval ${agent()} sent on your standing instruction with new terms, and did nothing. It's up to you now.`,
    es: (p) =>
      `${p.name} respondió a la aprobación que ${agent()} envió según tu instrucción permanente con términos nuevos, y no hizo nada. Ahora decides tú.`,
    ca: (p) =>
      `${p.name} va respondre a l'aprovació que ${agent()} va enviar segons la teva instrucció permanent amb termes nous, i no va fer res. Ara decideixes tu.`,
    fr: (p) =>
      `${p.name} a répondu à l'approbation qu'${agent()} a envoyée selon votre instruction permanente par de nouvelles conditions, et n'a rien fait. C'est à vous de décider.`,
  }),
  notAppliedNote: line<{ why: string }>({
    en: (p) =>
      `Your standing instruction did not apply: ${p.why}. It's up to you now.`,
    es: (p) =>
      `Tu instrucción permanente no se aplicó: ${p.why}. Ahora decides tú.`,
    ca: (p) =>
      `La teva instrucció permanent no s'ha aplicat: ${p.why}. Ara decideixes tu.`,
    fr: (p) =>
      `Votre instruction permanente ne s'est pas appliquée : ${p.why}. C'est à vous de décider.`,
  }),
  /** Before a Company's reason, quoted as its words. */
  itSays: line({
    en: () => "It says:",
    es: () => "Su motivo:",
    ca: () => "El seu motiu:",
    fr: () => "Son motif :",
  }),
  decline: line({
    en: () => "Decline",
    es: () => "Rechazar",
    ca: () => "Rebutja",
    fr: () => "Refuser",
  }),
  retrySame: line({
    en: () => "Retry the same approval",
    es: () => "Reintentar la misma aprobación",
    ca: () => "Torna a enviar la mateixa aprovació",
    fr: () => "Renvoyer la même approbation",
  }),

  // ── The guide ──────────────────────────────────────────────────────
  guideLabel: line({
    en: () => "What to do next",
    es: () => "Qué hacer ahora",
    ca: () => "Què cal fer ara",
    fr: () => "Que faire ensuite",
  }),
  guideStep: line<{ step: 0 | 1 | 2 | 3 }>({
    en: (p) =>
      ["Pick a company", "Sign in", "Ask for a change", "Approve it"][p.step]!,
    es: (p) =>
      ["Elige una empresa", "Inicia sesión", "Pide un cambio", "Apruébalo"][
        p.step
      ]!,
    ca: (p) =>
      ["Tria una empresa", "Inicia sessió", "Demana un canvi", "Aprova'l"][
        p.step
      ]!,
    fr: (p) =>
      [
        "Choisissez une entreprise",
        "Connectez-vous",
        "Demandez une modification",
        "Approuvez-la",
      ][p.step]!,
  }),
  guidePick: line({
    en: () =>
      "Pick one of the fictional companies, or enter any company’s address.",
    es: () =>
      "Elige una de las empresas ficticias, o escribe la dirección de cualquier empresa.",
    ca: () =>
      "Tria una de les empreses fictícies, o escriu l'adreça de qualsevol empresa.",
    fr: () =>
      "Choisissez l'une des entreprises fictives, ou saisissez l'adresse de n'importe quelle entreprise.",
  }),
  guideSignIn: line<Name & { people?: string | undefined }>({
    en: (p) =>
      `Sign in to ${p.name}${p.people ? ` as ${p.people}, its test customers` : ""}. You do it on the company’s own page; ${agent()} never sees a password. Press the button, or answer “yes” when ${agent()} asks in the chat.`,
    es: (p) =>
      `Inicia sesión en ${p.name}${p.people ? ` como ${or("es", p.people)}, sus clientes de prueba` : ""}. Lo haces en la propia página de la empresa; ${agent()} nunca ve una contraseña. Pulsa el botón, o responde «sí» cuando ${agent()} lo pregunte en el chat.`,
    ca: (p) =>
      `Inicia sessió a ${p.name}${p.people ? ` com a ${or("ca", p.people)}, els seus clients de prova` : ""}. Ho fas a la pàgina de l'empresa; ${agent()} mai no veu cap contrasenya. Prem el botó, o respon «sí» quan ${agent()} t'ho pregunti al xat.`,
    fr: (p) =>
      `Connectez-vous à ${p.name}${p.people ? ` en tant que ${or("fr", p.people)}, ses clients de test` : ""}. Cela se fait sur la page de l'entreprise ; ${agent()} ne voit jamais de mot de passe. Appuyez sur le bouton, ou répondez « oui » quand ${agent()} le demande dans la discussion.`,
  }),
  guideWrite: line({
    en: () =>
      `${agent()} can read your account. To let it propose changes, press “Request change permission”, or answer “yes” when ${agent()} asks in the chat.`,
    es: () =>
      `${agent()} puede leer tu cuenta. Para que pueda proponer cambios, pulsa «Pedir permiso de cambios», o responde «sí» cuando ${agent()} lo pregunte en el chat.`,
    ca: () =>
      `${agent()} pot llegir el teu compte. Perquè pugui proposar canvis, prem «Demanar permís de canvis», o respon «sí» quan ${agent()} t'ho pregunti al xat.`,
    fr: () =>
      `${agent()} peut lire votre compte. Pour lui permettre de proposer des modifications, appuyez sur « Demander l'autorisation de modifier », ou répondez « oui » quand ${agent()} le demande dans la discussion.`,
  }),
  /** `ask` is demo mode's own example, quoted as it runs. */
  guideDemoReads: line<Name & { ask?: string | undefined }>({
    en: (p) =>
      `Demo mode only reads at ${p.name}. To ask for a change${p.ask ? ` like “${p.ask}”` : ""}, add your own model in Model settings.`,
    es: (p) =>
      `El modo demo solo lee en ${p.name}. Para pedir un cambio${p.ask ? ` como «${p.ask}»` : ""}, añade tu propio modelo en los ajustes del modelo.`,
    ca: (p) =>
      `El mode demo només llegeix a ${p.name}. Per demanar un canvi${p.ask ? ` com ara «${p.ask}»` : ""}, afegeix el teu propi model a la configuració del model.`,
    fr: (p) =>
      `Le mode démo ne fait que lire chez ${p.name}. Pour demander une modification${p.ask ? ` comme « ${p.ask} »` : ""}, ajoutez votre propre modèle dans les réglages du modèle.`,
  }),
  /** `ask` is demo mode's own example, quoted as it runs. */
  guideAsk: line<{ ask?: string | undefined }>({
    en: (p) =>
      p.ask
        ? `Ask for a change. Try: “${p.ask}”`
        : `Ask ${agent()} for a change to your account.`,
    es: (p) =>
      p.ask
        ? `Pide un cambio. Prueba: «${p.ask}»`
        : `Pide a ${agent()} un cambio en tu cuenta.`,
    ca: (p) =>
      p.ask
        ? `Demana un canvi. Prova: «${p.ask}»`
        : `Demana a ${agent()} un canvi al teu compte.`,
    fr: (p) =>
      p.ask
        ? `Demandez une modification. Essayez : « ${p.ask} »`
        : `Demandez à ${agent()} une modification de votre compte.`,
  }),
  guideDone: line<Name>({
    en: (p) =>
      `Done: ${p.name} performed the change once. Its website shows the same data.`,
    es: (p) =>
      `Hecho: ${p.name} hizo el cambio una vez. Su web muestra los mismos datos.`,
    ca: (p) =>
      `Fet: ${p.name} ha fet el canvi una vegada. El seu web mostra les mateixes dades.`,
    fr: (p) =>
      `C'est fait : ${p.name} a effectué la modification une fois. Son site affiche les mêmes données.`,
  }),
  guideRefused: line<Name>({
    en: (p) =>
      `${p.name} refused the approval and performed nothing; the proposal says why. Approve it again once that is sorted out, or ask for the change again.`,
    es: (p) =>
      `${p.name} rechazó la aprobación y no hizo nada; la propuesta dice por qué. Vuelve a aprobarla cuando esté resuelto, o pide el cambio otra vez.`,
    ca: (p) =>
      `${p.name} va rebutjar l'aprovació i no va fer res; la proposta diu per què. Torna-la a aprovar quan estigui resolt, o demana el canvi un altre cop.`,
    fr: (p) =>
      `${p.name} a refusé l'approbation et n'a rien fait ; la proposition dit pourquoi. Approuvez-la de nouveau une fois le problème réglé, ou redemandez la modification.`,
  }),
  guideNewTerms: line<Name>({
    en: (p) =>
      `${p.name} answered the approval with new terms and performed nothing. Check the new terms, then approve them yourself or decline.`,
    es: (p) =>
      `${p.name} respondió a la aprobación con términos nuevos y no hizo nada. Revisa los términos nuevos y apruébalos tú o recházalos.`,
    ca: (p) =>
      `${p.name} va respondre a l'aprovació amb termes nous i no va fer res. Revisa els termes nous i aprova'ls tu o rebutja'ls.`,
    fr: (p) =>
      `${p.name} a répondu à l'approbation par de nouvelles conditions et n'a rien fait. Vérifiez-les, puis approuvez-les vous-même ou refusez.`,
  }),
  guideUnknown: line<Name>({
    en: (p) =>
      `The approval was sent, but ${p.name} hasn’t said whether the change was made, so it may or may not have been. Retry the same approval: ${p.name} performs it at most once. Don’t ask for the change again until the outcome is known.`,
    es: (p) =>
      `La aprobación se envió, pero ${p.name} no ha dicho si hizo el cambio, así que puede que sí o puede que no. Reintenta la misma aprobación: ${p.name} la ejecuta como mucho una vez. No vuelvas a pedir el cambio hasta saber el resultado.`,
    ca: (p) =>
      `L'aprovació s'ha enviat, però ${p.name} no ha dit si ha fet el canvi, així que potser sí i potser no. Torna a enviar la mateixa aprovació: ${p.name} l'executa com a molt una vegada. No tornis a demanar el canvi fins que se sàpiga el resultat.`,
    fr: (p) =>
      `L'approbation a été envoyée, mais ${p.name} n'a pas dit si la modification a été faite ; elle l'a peut-être été, ou pas. Renvoyez la même approbation : ${p.name} l'exécute une fois au plus. Ne redemandez pas la modification tant que le résultat n'est pas connu.`,
  }),
  guideHolding: line<Name>({
    en: (p) =>
      `${p.name} is holding the change. Check the exact terms, then approve it yourself: on its card, or by answering ${agent()}’s question in the chat.`,
    es: (p) =>
      `${p.name} tiene el cambio preparado. Revisa los términos exactos y apruébalo tú: en su tarjeta, o respondiendo a la pregunta de ${agent()} en el chat.`,
    ca: (p) =>
      `${p.name} té el canvi preparat. Revisa els termes exactes i aprova'l tu: a la seva targeta, o responent la pregunta de ${agent()} al xat.`,
    fr: (p) =>
      `${p.name} tient la modification prête. Vérifiez les conditions exactes, puis approuvez-la vous-même : sur sa carte, ou en répondant à la question d'${agent()} dans la discussion.`,
  }),
  guideDeclined: line<Name>({
    en: (p) =>
      `You declined the last proposal, so ${agent()} sent no approval to ${p.name} and nothing was done. Ask for the change again if you still want it.`,
    es: (p) =>
      `Rechazaste la última propuesta, así que ${agent()} no envió ninguna aprobación a ${p.name} y no se hizo nada. Vuelve a pedir el cambio si aún lo quieres.`,
    ca: (p) =>
      `Vas rebutjar l'última proposta, així que ${agent()} no va enviar cap aprovació a ${p.name} i no es va fer res. Torna a demanar el canvi si encara el vols.`,
    fr: (p) =>
      `Vous avez refusé la dernière proposition, donc ${agent()} n'a envoyé aucune approbation à ${p.name} et rien n'a été fait. Redemandez la modification si vous la voulez toujours.`,
  }),
  guideExpired: line<
    Name & { again?: "refused" | "new_terms" | "unknown" | undefined }
  >({
    en: (p) =>
      p.again === "refused"
        ? `The last proposal was approved, but ${p.name} refused the approval and performed nothing. Its terms then expired. Ask for the change again to get fresh terms.`
        : p.again === "new_terms"
          ? `${p.name} answered the approval with new terms and performed nothing, and the new terms expired before they were approved. Ask for the change again to get fresh terms.`
          : "The last proposal expired before it was approved, so nothing was performed. Ask for the change again to get fresh terms.",
    es: (p) =>
      p.again === "refused"
        ? `La última propuesta se aprobó, pero ${p.name} rechazó la aprobación y no hizo nada. Luego sus términos caducaron. Vuelve a pedir el cambio para recibir términos nuevos.`
        : p.again === "new_terms"
          ? `${p.name} respondió a la aprobación con términos nuevos y no hizo nada, y esos términos caducaron antes de aprobarse. Vuelve a pedir el cambio para recibir términos nuevos.`
          : "La última propuesta caducó antes de aprobarse, así que no se hizo nada. Vuelve a pedir el cambio para recibir términos nuevos.",
    ca: (p) =>
      p.again === "refused"
        ? `L'última proposta es va aprovar, però ${p.name} va rebutjar l'aprovació i no va fer res. Després els termes van caducar. Torna a demanar el canvi per rebre termes nous.`
        : p.again === "new_terms"
          ? `${p.name} va respondre a l'aprovació amb termes nous i no va fer res, i aquests termes van caducar abans d'aprovar-se. Torna a demanar el canvi per rebre termes nous.`
          : "L'última proposta va caducar abans d'aprovar-se, així que no es va fer res. Torna a demanar el canvi per rebre termes nous.",
    fr: (p) =>
      p.again === "refused"
        ? `La dernière proposition a été approuvée, mais ${p.name} a refusé l'approbation et n'a rien fait. Ses conditions ont ensuite expiré. Redemandez la modification pour obtenir de nouvelles conditions.`
        : p.again === "new_terms"
          ? `${p.name} a répondu à l'approbation par de nouvelles conditions et n'a rien fait, et ces conditions ont expiré avant d'être approuvées. Redemandez la modification pour obtenir de nouvelles conditions.`
          : "La dernière proposition a expiré avant d'être approuvée, donc rien n'a été fait. Redemandez la modification pour obtenir de nouvelles conditions.",
  }),
  guideCompanyDeclined: line<Name>({
    en: (p) =>
      `${p.name} declined the approval and performed nothing; the proposal shows its reason, if it gave one. You can ask for a different change.`,
    es: (p) =>
      `${p.name} rechazó la aprobación y no hizo nada; la propuesta muestra su motivo, si lo dio. Puedes pedir otro cambio.`,
    ca: (p) =>
      `${p.name} va rebutjar l'aprovació i no va fer res; la proposta en mostra el motiu, si en va donar. Pots demanar un altre canvi.`,
    fr: (p) =>
      `${p.name} a refusé l'approbation et n'a rien fait ; la proposition indique sa raison, s'il en a donné une. Vous pouvez demander une autre modification.`,
  }),
  guideSuperseded: line<Name>({
    en: (p) =>
      `${p.name} offered new terms instead of performing the last proposal. Ask for the change again to see the terms it offers now.`,
    es: (p) =>
      `${p.name} ofreció términos nuevos en lugar de hacer la última propuesta. Vuelve a pedir el cambio para ver los términos que ofrece ahora.`,
    ca: (p) =>
      `${p.name} va oferir termes nous en lloc de fer l'última proposta. Torna a demanar el canvi per veure els termes que ofereix ara.`,
    fr: (p) =>
      `${p.name} a proposé de nouvelles conditions au lieu d'exécuter la dernière proposition. Redemandez la modification pour voir les conditions proposées maintenant.`,
  }),
  guideDidntGoThrough: line({
    en: () => "The last proposal didn’t go through. Ask for the change again.",
    es: () =>
      "La última propuesta no salió adelante. Vuelve a pedir el cambio.",
    ca: () =>
      "L'última proposta no ha tirat endavant. Torna a demanar el canvi.",
    fr: () =>
      "La dernière proposition n'a pas abouti. Redemandez la modification.",
  }),

  // ── The page's own error lines ─────────────────────────────────────
  consentNotCompleted: line<Name>({
    en: (p) =>
      `Consent was not completed at ${p.name}. Your previous access there has not changed. You can try again.`,
    es: (p) =>
      `El consentimiento no se completó en ${p.name}. Tu acceso anterior allí no ha cambiado. Puedes volver a intentarlo.`,
    ca: (p) =>
      `El consentiment no es va completar a ${p.name}. El teu accés anterior no ha canviat. Ho pots tornar a provar.`,
    fr: (p) =>
      `Le consentement n'a pas été finalisé chez ${p.name}. Votre accès précédent n'a pas changé. Vous pouvez réessayer.`,
  }),
  noConsentCompletion: line<Name>({
    en: (p) =>
      `No consent completion was received from ${p.name}. Reload to check account status before trying again.`,
    es: (p) =>
      `No llegó la confirmación del consentimiento de ${p.name}. Recarga para comprobar el estado de la cuenta antes de volver a intentarlo.`,
    ca: (p) =>
      `No ha arribat la confirmació del consentiment de ${p.name}. Torna a carregar per comprovar l'estat del compte abans de tornar-ho a provar.`,
    fr: (p) =>
      `Aucune confirmation de consentement n'est arrivée de ${p.name}. Rechargez pour vérifier l'état du compte avant de réessayer.`,
  }),
  allowPopups: line({
    en: () =>
      "Allow popups for this site, then try the sign-in or permission request again.",
    es: () =>
      "Permite las ventanas emergentes en este sitio y vuelve a intentar el inicio de sesión o la petición de permiso.",
    ca: () =>
      "Permet les finestres emergents en aquest lloc i torna a provar l'inici de sessió o la petició de permís.",
    fr: () =>
      "Autorisez les fenêtres pop-up pour ce site, puis réessayez la connexion ou la demande d'autorisation.",
  }),
  didntReach: line({
    en: () => "That didn't reach the company. Nothing was changed; try again.",
    es: () =>
      "Eso no llegó a la empresa. No ha cambiado nada; inténtalo de nuevo.",
    ca: () =>
      "Això no ha arribat a l'empresa. No ha canviat res; torna-ho a provar.",
    fr: () =>
      "Cela n'est pas parvenu à l'entreprise. Rien n'a changé ; réessayez.",
  }),
  decisionUnconfirmed: line({
    en: () =>
      "Poppy could not confirm the decision. Check the outcome with the Company before taking another action.",
    es: () =>
      "Poppy no pudo confirmar la decisión. Comprueba el resultado con la empresa antes de hacer nada más.",
    ca: () =>
      "Poppy no ha pogut confirmar la decisió. Comprova el resultat amb l’empresa abans de fer res més.",
    fr: () =>
      "Poppy n’a pas pu confirmer la décision. Vérifiez le résultat auprès de l’entreprise avant toute autre action.",
  }),
  decisionSaveUnconfirmed: line({
    en: () =>
      "The Company reported success, but Poppy could not confirm that the decision was saved. Do not approve it again.",
    es: () =>
      "La empresa comunicó que la acción se realizó, pero Poppy no pudo confirmar que se guardara la decisión. No vuelvas a aprobarla.",
    ca: () =>
      "L’empresa ha comunicat que l’acció s’ha fet, però Poppy no ha pogut confirmar que s’hagi desat la decisió. No la tornis a aprovar.",
    fr: () =>
      "L’entreprise a signalé que l’action avait réussi, mais Poppy n’a pas pu confirmer l’enregistrement de la décision. Ne l’approuvez pas de nouveau.",
  }),
  accountActionFailed: line({
    en: () => "Account action failed.",
    es: () => "La acción de la cuenta falló.",
    ca: () => "L'acció del compte ha fallat.",
    fr: () => "L'action sur le compte a échoué.",
  }),
  couldNotChangeUse: line<{ label: string }>({
    en: (p) => `Could not change Use ${p.label}.`,
    es: (p) => `No se pudo cambiar Usar ${p.label}.`,
    ca: (p) => `No s'ha pogut canviar Fes servir ${p.label}.`,
    fr: (p) => `Impossible de modifier Utiliser ${p.label}.`,
  }),
  couldNotRevoke: line<{ grant: "fdx" | "espi" }>({
    en: (p) =>
      `Could not revoke the ${p.grant === "fdx" ? "FDX consent" : "ESPI authorization"}.`,
    es: (p) =>
      `No se pudo revocar ${p.grant === "fdx" ? "el consentimiento FDX" : "la autorización ESPI"}.`,
    ca: (p) =>
      `No s'ha pogut revocar ${p.grant === "fdx" ? "el consentiment FDX" : "l'autorització ESPI"}.`,
    fr: (p) =>
      `Impossible de révoquer ${p.grant === "fdx" ? "le consentement FDX" : "l'autorisation ESPI"}.`,
  }),
  couldNotList: line({
    en: () => "Could not list the statements.",
    es: () => "No se pudieron listar los extractos.",
    ca: () => "No s'han pogut llistar els extractes.",
    fr: () => "Impossible de lister les relevés.",
  }),
  couldNotDownload: line({
    en: () => "Could not download the statement.",
    es: () => "No se pudo descargar el extracto.",
    ca: () => "No s'ha pogut baixar l'extracte.",
    fr: () => "Impossible de télécharger le relevé.",
  }),
  couldNotConnect: line({
    en: () => "Could not connect to the Company.",
    es: () => "No se pudo conectar con la empresa.",
    ca: () => "No s'ha pogut connectar amb l'empresa.",
    fr: () => "Impossible de se connecter à l'entreprise.",
  }),
  discoveryFailed: line({
    en: () => "Discovery failed. Try again.",
    es: () => "El descubrimiento falló. Inténtalo de nuevo.",
    ca: () => "El descobriment ha fallat. Torna-ho a provar.",
    fr: () => "La découverte a échoué. Réessayez.",
  }),
  alreadyConnected: line<Name>({
    en: (p) => `This conversation is already connected to ${p.name}.`,
    es: (p) => `Esta conversación ya está conectada a ${p.name}.`,
    ca: (p) => `Aquesta conversa ja està connectada a ${p.name}.`,
    fr: (p) => `Cette conversation est déjà connectée à ${p.name}.`,
  }),
  atMostConnect: line<{ most: number }>({
    en: (p) =>
      `A conversation works with at most ${p.most} companies. Remove one to connect another.`,
    es: (p) =>
      `Una conversación funciona con ${p.most} empresas como máximo. Quita una para conectar otra.`,
    ca: (p) =>
      `Una conversa funciona amb ${p.most} empreses com a màxim. Treu-ne una per connectar-ne una altra.`,
    fr: (p) =>
      `Une conversation fonctionne avec ${p.most} entreprises au plus. Retirez-en une pour en connecter une autre.`,
  }),
  disclosureUnconfirmed: line({
    en: () =>
      "The reply was lost. Check for a pending proposal before sharing again. Nothing was approved by this message.",
    es: () =>
      "Se perdió la respuesta. Antes de volver a compartir los datos, comprueba si hay una propuesta pendiente. Este mensaje no aprobó nada.",
    ca: () =>
      "S’ha perdut la resposta. Abans de tornar a compartir les dades, comprova si hi ha una proposta pendent. Aquest missatge no ha aprovat res.",
    fr: () =>
      "La réponse a été perdue. Vérifiez si une proposition est en attente avant de partager à nouveau les données. Ce message n’a rien approuvé.",
  }),
  chatFailedRetry: line({
    en: () => "Chat failed. Please try again.",
    es: () => "El chat falló. Inténtalo de nuevo.",
    ca: () => "El xat ha fallat. Torna-ho a provar.",
    fr: () => "La discussion a échoué. Veuillez réessayer.",
  }),
  chatFailed: line({
    en: () => "Chat failed.",
    es: () => "El chat falló.",
    ca: () => "El xat ha fallat.",
    fr: () => "La discussion a échoué.",
  }),

  // ── The address form ───────────────────────────────────────────────
  connectLabel: line({
    en: () => "Connect to a Company",
    es: () => "Conectar con una empresa",
    ca: () => "Connecta amb una empresa",
    fr: () => "Se connecter à une entreprise",
  }),
  companyAddress: line({
    en: () => "Company address",
    es: () => "Dirección de la empresa",
    ca: () => "Adreça de l'empresa",
    fr: () => "Adresse de l'entreprise",
  }),
  connect: line({
    en: () => "Connect",
    es: () => "Conectar",
    ca: () => "Connecta",
    fr: () => "Se connecter",
  }),
  connectingTo: line<Name>({
    en: (p) => `Connecting to ${p.name}…`,
    es: (p) => `Conectando con ${p.name}…`,
    ca: (p) => `Connectant amb ${p.name}…`,
    fr: (p) => `Connexion à ${p.name}…`,
  }),
  notConnectedYet: line({
    en: () => "Not connected yet.",
    es: () => "Aún sin conectar.",
    ca: () => "Encara no connectat.",
    fr: () => "Pas encore connecté.",
  }),
} as const;

/** The lab's Companies' kinds of business, as their cards name them. */
const SECTORS: Record<string, Record<Exclude<Language, "en">, string>> = {
  Grocery: { es: "Supermercado", ca: "Supermercat", fr: "Épicerie" },
  Restaurant: { es: "Restaurante", ca: "Restaurant", fr: "Restaurant" },
  Bank: { es: "Banco", ca: "Banc", fr: "Banque" },
  Airline: { es: "Aerolínea", ca: "Aerolínia", fr: "Compagnie aérienne" },
  Utility: { es: "Suministros", ca: "Subministraments", fr: "Énergie" },
};

/** The fields an approval's amount can be in (`approvalTotal`). */
const AMOUNTS: Record<string, Record<Exclude<Language, "en">, string>> = {
  amount_due_cents: {
    es: "Importe a pagar",
    ca: "Import a pagar",
    fr: "Montant dû",
  },
  amount_cents: { es: "Importe", ca: "Import", fr: "Montant" },
  new_total_cents: { es: "Total", ca: "Total", fr: "Total" },
  total_cents: { es: "Total", ca: "Total", fr: "Total" },
  refund_cents: { es: "Reembolso", ca: "Reemborsament", fr: "Remboursement" },
};

/** The money rows of Juniper's and Lantern's terms: en, es, ca, fr. */
const MONEY = {
  subtotal_cents: ["Products", "Productos", "Productes", "Produits"],
  delivery_fee_cents: ["Delivery", "Entrega", "Entrega", "Livraison"],
  tax_cents: ["Tax", "Impuestos", "Impostos", "Taxes"],
  total_cents: ["Total", "Total", "Total", "Total"],
  fee_cents: [
    "Change fee",
    "Cargo por cambio",
    "Càrrec pel canvi",
    "Frais de modification",
  ],
  unit_price_cents: [
    "Unit price",
    "Precio unitario",
    "Preu unitari",
    "Prix unitaire",
  ],
  before_total_cents: [
    "Previous total",
    "Total anterior",
    "Total anterior",
    "Total précédent",
  ],
  price_difference_cents: [
    "Difference",
    "Diferencia",
    "Diferència",
    "Différence",
  ],
  new_total_cents: ["New total", "Total nuevo", "Total nou", "Nouveau total"],
  refund_cents: ["Refund", "Reembolso", "Reemborsament", "Remboursement"],
} as const;
export type MoneyKey = keyof typeof MONEY;
export const MONEY_KEYS = Object.keys(MONEY) as MoneyKey[];

/** "Elena or Robin", with the language's "or". */
const or = (language: Language, people: string) =>
  listIn(language, people.split(" or "), "or");

export type PageLineKey = keyof typeof PAGE_LINES;
export type PageLineParams<K extends PageLineKey> = Parameters<
  (typeof PAGE_LINES)[K]["en"]
>[0];

/** One of the page's lines, in the language, with its facts filled in. */
export function pageSay<K extends PageLineKey>(
  language: Language,
  key: K,
  ...params: PageLineParams<K> extends Record<string, never>
    ? []
    : [PageLineParams<K>]
): string {
  const phrase = PAGE_LINES[key][language] as (p: unknown) => string;
  return phrase(params[0] ?? {});
}

/**
 * A Company's reason for declining, quoted as its words in a sentence that
 * follows another, in the language: " It says: “…”". The reason is never
 * translated. Nothing without a reason.
 */
export function saysReason(language: Language, reason: string | undefined) {
  const words = reason?.trim();
  if (!words) return "";
  if (language === "en") return declinedReason(words);
  const stop = /[.!?…]["'”’»)\]]*$/.test(words) ? "" : ".";
  return ` ${pageSay(language, "itSays")} ${quoteIn(language, words)}${stop}`;
}

/** "17:42", or "27 nov, 17:42" when it isn't today, in the language. */
export function whenIn(language: Language, at: number, now = Date.now()) {
  const d = new Date(at);
  const pad = (n: number) => String(n).padStart(2, "0");
  const hour = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return d.toDateString() === new Date(now).toDateString()
    ? hour
    : `${d.toLocaleDateString(LOCALES[language], { day: "numeric", month: "short" })}, ${hour}`;
}

/** A day, "Friday 4 December", as the language writes it. */
export const dayIn = (language: Language, at: number) =>
  new Date(at).toLocaleDateString(LOCALES[language], {
    weekday: "long",
    day: "numeric",
    month: "long",
  });

/** A date and time in full, as the language writes it. */
export const dateTimeIn = (language: Language, at: number) =>
  new Date(at).toLocaleString(LOCALES[language]);

/** Current steps use their facts; historical steps still carry only English. */
export function stepIn(language: Language, step: AgentStep) {
  const say = <K extends PageLineKey>(
    key: K,
    ...params: PageLineParams<K> extends Record<string, never>
      ? []
      : [PageLineParams<K>]
  ) => pageSay(language, key, ...params);
  const event = protocolEvent(step.event);
  if (!event) return legacyStepIn(language, step);
  switch (event.kind) {
    case "not-sent":
      return say("stepUnsent", {
        url: event.target,
        why: say("unsentWhy", { why: event.reason }),
      });
    case "http-error":
      if (event.status < 500)
        return say("stepRefused", {
          url: event.url,
          status: httpStatus(event),
        });
      return say("stepRequestFailed", {
        url: event.url,
        status: httpStatus(event),
      });
    case "request":
      return say(
        event.method === "GET" || event.method === "HEAD"
          ? "stepReadSent"
          : "stepSent",
        { url: event.url },
      );
    case "mcp-read":
      return say("stepUsed", { tool: event.tool });
    case "approval-required":
      return say("stepAskedApproval");
    case "session":
      return say("stepSession", { signedIn: event.signedIn });
    case "tools-loaded":
      return say("stepFound", { count: event.count, readOnly: event.readOnly });
    case "company-agent":
      return say("stepAgentAt", { url: event.url });
    case "mcp-initialized":
      return step.text;
  }
}

function legacyStepIn(language: Language, { text, state }: AgentStep) {
  const say = <K extends PageLineKey>(
    key: K,
    ...params: PageLineParams<K> extends Record<string, never>
      ? []
      : [PageLineParams<K>]
  ) => pageSay(language, key, ...params);
  let m: RegExpExecArray | null;
  if (
    (m = /^(?:Did not send a request to|Did not ask for) (\S+) \((.+)\)$/.exec(
      text,
    ))
  ) {
    const why =
      m[2] === "sign-in needed"
        ? "signin"
        : m[2] === "permission not granted"
          ? "permission"
          : /wasn't asked of this Company/.test(m[2]!)
            ? "notAsked"
            : undefined;
    return say("stepUnsent", {
      url: m[1]!,
      why: why ? say("unsentWhy", { why }) : m[2]!,
    });
  }
  if ((m = /^The Company refused the request to (\S+) \((.+)\)$/.exec(text)))
    return say("stepRefused", { url: m[1]!, status: m[2]! });
  if ((m = /^Request to (\S+) failed(?: \((.+)\))?$/.exec(text)))
    return say("stepRequestFailed", {
      url: m[1]!,
      ...(m[2] ? { status: m[2] } : {}),
    });
  if ((m = /^Read (\S+)$/.exec(text)))
    return say(state === "failed" ? "stepRequestFailed" : "stepRead", {
      url: m[1]!,
    });
  if ((m = /^Sent a read request to (\S+)$/.exec(text)))
    return say("stepReadSent", { url: m[1]! });
  if ((m = /^Sent a request to (\S+)$/.exec(text)))
    return say("stepSent", { url: m[1]! });
  if ((m = /^Used (.+)$/.exec(text))) return say("stepUsed", { tool: m[1]! });
  if (text === "Talked to the Company's own agent") return say("stepTalked");
  if (text === "Asked for your approval; nothing was done yet")
    return say("stepAskedApproval");
  if (text === "Asked the Company to hand the conversation to a person")
    return say("stepHandoff");
  if ((m = /^Started a Poppy Session, (signed in|signed out)$/.exec(text)))
    return say("stepSession", { signedIn: m[1] === "signed in" });
  if ((m = /^Connected to (.+) · discovery read at (\S+)$/.exec(text)))
    return say("stepConnected", { name: m[1]!, path: m[2]! });
  if ((m = /^Company Agent conversations at (\S+)$/.exec(text)))
    return say("stepAgentAt", { url: m[1]! });
  if (text === "Tasks unavailable · carrying on as if none are excluded")
    return say("stepNoTasks");
  if (text === "Account grant revoked · Session signed out")
    return say("stepGrantRevoked");
  if ((m = /^(.+) already ended · signed out$/.exec(text)))
    return say("stepAlreadyEnded", { what: m[1]! });
  if ((m = /^Found (\d+) (API|read-only) tools at the Company$/.exec(text)))
    return say("stepFound", {
      count: Number(m[1]),
      readOnly: m[2] === "read-only",
    });
  return text;
}

/** What a step was, how, with what access and how it ended, in the language. */
export function stepDetailIn(language: Language, step: AgentStep) {
  return [
    pageSay(language, "stepHow", { how: step.how }),
    ...(step.access
      ? [pageSay(language, "stepAccess", { access: step.access })]
      : []),
    ...(step.state === "waiting" ? [pageSay(language, "stepWaiting")] : []),
    ...(step.state === "failed" ? [pageSay(language, "stepFailed")] : []),
  ].join(" · ");
}
