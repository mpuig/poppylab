import {
  explicitApprovalPhrase,
  explicitDeclinePhrase,
} from "./voice-approval.ts";
import type { Language, Proposal } from "../../shared/types.ts";

export type Copy = {
  appName: string;
  subtitle: string;
  settings: string;
  signOut: string;
  newConversation: string;
  // Auth
  authTitle: string;
  authDescription: string;
  targetServer: string;
  createPasskey: string;
  signInPasskey: string;
  accountLabel: string;
  accountLabelPlaceholder: string;
  useTokensTab: string;
  usePasskeyTab: string;
  accessTokenLabel: string;
  refreshTokenLabel: string;
  connectWithTokens: string;
  crossOriginNotice: string;
  // Voice stage
  startContinuous: string;
  stopContinuous: string;
  cancelVoiceStartup: string;
  checkCompanyOutcome: string;
  muteMic: string;
  unmuteMic: string;
  interruptSpeech: string;
  stateIdle: string;
  stateListening: string;
  stateCapturing: string;
  stateTranscribing: string;
  stateThinking: string;
  stateSpeaking: string;
  stateMuted: string;
  voiceHint: string;
  missingElevenLabsKey: string;
  missingModelKey: string;
  openSettings: string;
  // Companies
  companiesTitle: string;
  signedIn: string;
  signedOut: string;
  signingIn: string;
  accessLost: string;
  signInAction: string;
  connectCompanyHint: string;
  // Transcript & cards
  emptyTranscript: string;
  roleUser: string;
  roleAgent: string;
  roleCompany: string;
  companyWordsLabel: string;
  approve: string;
  decline: string;
  retry: string;
  markDone: string;
  markNotDone: string;
  voiceApprovalHint: (proposal: Proposal) => string;
  tapApprovalHint: string;
  proposalPending: string;
  proposalSucceeded: string;
  proposalDeclined: string;
  proposalExpired: string;
  proposalFailed: string;
  proposalUnknown: string;
  proposalExecuting: string;
  openSignInLink: string;
  signInLinkHint: string;
  typeFallbackPlaceholder: string;
  send: string;
  // Settings drawer
  settingsTitle: string;
  close: string;
  sectionPoppy: string;
  sectionElevenLabs: string;
  elevenLabsKeyLabel: string;
  serverKeyConfigured: string;
  voiceLabel: string;
  loadVoices: string;
  ttsModelLabel: string;
  sectionModel: string;
  providerLabel: string;
  modelNameLabel: string;
  modelApiKeyLabel: string;
  rememberKeyLabel: string;
  sectionVad: string;
  vadSensitivityLabel: string;
  saveSettings: string;
};

export const LANGUAGE_LABELS: Record<Language, string> = {
  es: "Español",
  en: "English",
};

const es: Copy = {
  appName: "Poppy Voice",
  subtitle: "Asistente personal por voz · Poppy Lab",
  settings: "Ajustes",
  signOut: "Cerrar sesión",
  newConversation: "Nueva conversación",
  authTitle: "Habla con Iris, tu asistente personal",
  authDescription:
    "Conversa por voz en tiempo real con Iris para buscar servicios compatibles con Poppy, consultar tu información y aprobar acciones de forma segura. Crea una cuenta con tu passkey o inicia sesión con la que ya usas en Poppy Lab.",
  targetServer: "Servidor de Poppy",
  createPasskey: "Crear cuenta con Passkey",
  signInPasskey: "Iniciar sesión con Passkey",
  accountLabel: "Etiqueta de cuenta (opcional)",
  accountLabelPlaceholder: "Ej. Casa, Demo voz",
  useTokensTab: "Tokens de sesión API",
  usePasskeyTab: "Passkey (WebAuthn)",
  accessTokenLabel: "Access token (poppy_at.…)",
  refreshTokenLabel: "Refresh token (poppy_rt.…)",
  connectWithTokens: "Conectar con tokens",
  crossOriginNotice:
    "Nota: los navegadores restringen WebAuthn entre dominios distintos. Desde localhost, los passkeys funcionan contra http://localhost:3000; para https://poppylab.dev pega un par de tokens de sesión API o despliega esta app bajo el mismo dominio.",
  startContinuous: "Iniciar conversación continua",
  stopContinuous: "Pausar voz",
  cancelVoiceStartup: "Cancelar inicio de voz",
  checkCompanyOutcome: "Consulta con la empresa para saber qué ocurrió.",
  muteMic: "Silenciar micro",
  unmuteMic: "Activar micro",
  interruptSpeech: "Interrumpir",
  stateIdle: "En pausa",
  stateListening: "Escuchando… habla cuando quieras",
  stateCapturing: "Captando tu voz…",
  stateTranscribing: "Transcribiendo con ElevenLabs…",
  stateThinking: "Iris está consultando…",
  stateSpeaking: "Iris está hablando (puedes interrumpir)",
  stateMuted: "Micrófono silenciado",
  voiceHint:
    "Conversación manos libres: habla con naturalidad, Iris responderá frase a frase y puedes interrumpirla en cualquier momento.",
  missingElevenLabsKey: "Añade tu clave de API en Ajustes para activar la voz.",
  missingModelKey:
    "Añade tu API key del modelo en Ajustes para conversación libre, o usa el modo Demo.",
  openSettings: "Abrir ajustes",
  companiesTitle: "Empresas",
  signedIn: "Conectada",
  signedOut: "Sin sesión",
  signingIn: "Iniciando sesión…",
  accessLost: "Sesión caducada",
  signInAction: "Iniciar sesión",
  connectCompanyHint:
    "Toca una empresa o pídele a Iris por voz que se conecte:",
  emptyTranscript:
    "Pulsa «Iniciar conversación continua» y habla con Iris. Puedes decir por ejemplo: «Conéctate con Harborline Bank y dime mi saldo».",
  roleUser: "Tú",
  roleAgent: "Iris",
  roleCompany: "Empresa",
  companyWordsLabel: "Palabras de la empresa",
  approve: "Aprobar",
  decline: "Rechazar",
  retry: "Reintentar",
  markDone: "Confirmar realizada",
  markNotDone: "No se realizó",
  voiceApprovalHint: (proposal) =>
    `Con la voz activada, di «${explicitApprovalPhrase(proposal, "es")}» o «${explicitDeclinePhrase("es")}». También puedes usar los botones.`,
  tapApprovalHint: "Usa los botones para aprobar o rechazar esta propuesta.",
  proposalPending: "Pendiente de aprobación",
  proposalSucceeded: "Aprobada y realizada",
  proposalDeclined: "Rechazada",
  proposalExpired: "Expirada",
  proposalFailed: "Fallida",
  proposalUnknown: "Resultado desconocido",
  proposalExecuting: "Ejecutando…",
  openSignInLink: "Abrir página de consentimiento",
  signInLinkHint:
    "Enlace de un solo uso. Al completar el acceso en la pestaña de la empresa, Iris continuará aquí automáticamente.",
  typeFallbackPlaceholder: "O escribe un mensaje a Iris…",
  send: "Enviar",
  settingsTitle: "Configuración",
  close: "Cerrar",
  sectionPoppy: "Servidor Poppy",
  sectionElevenLabs: "Voz (ElevenLabs)",
  elevenLabsKeyLabel: "ElevenLabs API key",
  serverKeyConfigured:
    "Clave configurada en el servidor. Puedes sobreescribirla aquí si quieres.",
  voiceLabel: "Voz de Iris",
  loadVoices: "Cargar voces",
  ttsModelLabel: "Modelo TTS",
  sectionModel: "Modelo de conversación (LLM)",
  providerLabel: "Proveedor",
  modelNameLabel: "Modelo (opcional)",
  modelApiKeyLabel: "API key del modelo",
  rememberKeyLabel: "Recordar esta clave en este navegador (localStorage)",
  sectionVad: "Detección de voz (VAD)",
  vadSensitivityLabel: "Sensibilidad del micrófono",
  saveSettings: "Guardar y aplicar",
};

const en: Copy = {
  appName: "Poppy Voice",
  subtitle: "Personal voice assistant · Poppy Lab",
  settings: "Settings",
  signOut: "Sign out",
  newConversation: "New conversation",
  authTitle: "Talk to Iris, your personal assistant",
  authDescription:
    "Have a natural voice conversation with Iris to discover Poppy-compatible services, check your accounts, and approve actions securely. Create an account with a passkey or sign in with the one you already use on Poppy Lab.",
  targetServer: "Poppy server",
  createPasskey: "Create account with Passkey",
  signInPasskey: "Sign in with Passkey",
  accountLabel: "Account label (optional)",
  accountLabelPlaceholder: "e.g. Home, Voice Demo",
  useTokensTab: "API Session Tokens",
  usePasskeyTab: "Passkey (WebAuthn)",
  accessTokenLabel: "Access token (poppy_at.…)",
  refreshTokenLabel: "Refresh token (poppy_rt.…)",
  connectWithTokens: "Connect with tokens",
  crossOriginNotice:
    "Note: browsers restrict WebAuthn across domains. From localhost, passkeys work against http://localhost:3000; for https://poppylab.dev paste API session tokens or deploy under the same domain.",
  startContinuous: "Start continuous conversation",
  stopContinuous: "Pause voice",
  cancelVoiceStartup: "Cancel voice startup",
  checkCompanyOutcome: "Check with the company to find out what happened.",
  muteMic: "Mute mic",
  unmuteMic: "Unmute mic",
  interruptSpeech: "Interrupt",
  stateIdle: "Paused",
  stateListening: "Listening… speak anytime",
  stateCapturing: "Capturing your voice…",
  stateTranscribing: "Transcribing with ElevenLabs…",
  stateThinking: "Iris is checking…",
  stateSpeaking: "Iris is speaking (you can interrupt)",
  stateMuted: "Microphone muted",
  voiceHint:
    "Hands-free conversation: speak naturally, Iris streams spoken replies sentence by sentence and supports barge-in.",
  missingElevenLabsKey: "Add your API key in Settings to enable voice.",
  missingModelKey:
    "Add your LLM API key in Settings for open conversation, or switch to Demo mode.",
  openSettings: "Open settings",
  companiesTitle: "Companies",
  signedIn: "Signed in",
  signedOut: "Signed out",
  signingIn: "Signing in…",
  accessLost: "Access lost",
  signInAction: "Sign in",
  connectCompanyHint: "Tap a Company or ask Iris by voice to connect:",
  emptyTranscript:
    "Press “Start continuous conversation” and talk to Iris. Try saying: “Connect to Harborline Bank and check my balance.”",
  roleUser: "You",
  roleAgent: "Iris",
  roleCompany: "Company",
  companyWordsLabel: "Company's words",
  approve: "Approve",
  decline: "Decline",
  retry: "Retry",
  markDone: "Confirm done",
  markNotDone: "Not done",
  voiceApprovalHint: (proposal) =>
    `When voice is on, say “${explicitApprovalPhrase(proposal, "en")}” or “${explicitDeclinePhrase("en")}”. You can also use the buttons.`,
  tapApprovalHint: "Use the buttons to approve or decline this proposal.",
  proposalPending: "Awaiting approval",
  proposalSucceeded: "Approved & completed",
  proposalDeclined: "Declined",
  proposalExpired: "Expired",
  proposalFailed: "Failed",
  proposalUnknown: "Outcome unknown",
  proposalExecuting: "Executing…",
  openSignInLink: "Open consent page",
  signInLinkHint:
    "One-time sign-in link. Once you finish in the Company's tab, Iris updates here automatically.",
  typeFallbackPlaceholder: "Or type a message to Iris…",
  send: "Send",
  settingsTitle: "Settings",
  close: "Close",
  sectionPoppy: "Poppy Server",
  sectionElevenLabs: "Voice (ElevenLabs)",
  elevenLabsKeyLabel: "ElevenLabs API key",
  serverKeyConfigured:
    "Key configured on server. You can override it here if needed.",
  voiceLabel: "Iris voice",
  loadVoices: "Load voices",
  ttsModelLabel: "TTS model",
  sectionModel: "Conversation Model (LLM)",
  providerLabel: "Provider",
  modelNameLabel: "Model (optional)",
  modelApiKeyLabel: "Model API key",
  rememberKeyLabel: "Remember this key in this browser (localStorage)",
  sectionVad: "Voice Activity Detection (VAD)",
  vadSensitivityLabel: "Microphone sensitivity",
  saveSettings: "Save & apply",
};

export const COPY: Record<Language, Copy> = { es, en };
