import type { Language } from "../../shared/types.ts";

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
  voiceApprovalHint: string;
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
  rememberKeysLabel: string;
  sectionVad: string;
  vadSensitivityLabel: string;
  saveSettings: string;
};

export const LANGUAGE_LABELS: Record<Language, string> = {
  es: "Español",
  en: "English",
  ca: "Català",
  fr: "Français",
};

const es: Copy = {
  appName: "Poppy Voice",
  subtitle: "Cliente externo de voz para Iris (PAP 1.0)",
  settings: "Ajustes",
  signOut: "Cerrar sesión",
  newConversation: "Nueva conversación",
  authTitle: "Conecta como cliente externo de Poppy",
  authDescription:
    "Este voicebot usa el API /api/v1 de Iris con sesiones de dispositivo (Bearer + refresh rotatorio) y enlaces de sign-in de un solo uso.",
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
  missingElevenLabsKey:
    "Añade tu API key de ElevenLabs en Ajustes (o ELEVENLABS_API_KEY en .env.local.local) para activar voz STT/TTS.",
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
    "Pulsa «Iniciar conversación continua» o escribe abajo. Puedes decir por ejemplo: «Conéctate con Harborline Bank y dime mi saldo».",
  roleUser: "Tú",
  roleAgent: "Iris",
  roleCompany: "Empresa",
  companyWordsLabel: "Palabras de la empresa",
  approve: "Aprobar",
  decline: "Rechazar",
  retry: "Reintentar",
  markDone: "Confirmar realizada",
  markNotDone: "No se realizó",
  voiceApprovalHint:
    "También puedes responder por voz: «Sí, apruébalo» o «No».",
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
    "Clave configurada en el servidor (.env.local.local). Puedes sobreescribirla aquí si quieres.",
  voiceLabel: "Voz de Iris",
  loadVoices: "Cargar voces",
  ttsModelLabel: "Modelo TTS",
  sectionModel: "Modelo de conversación (LLM)",
  providerLabel: "Proveedor",
  modelNameLabel: "Modelo (opcional)",
  modelApiKeyLabel: "API key del modelo",
  rememberKeysLabel: "Recordar claves en este navegador (localStorage)",
  sectionVad: "Detección de voz (VAD)",
  vadSensitivityLabel: "Sensibilidad del micrófono",
  saveSettings: "Guardar y aplicar",
};

const en: Copy = {
  appName: "Poppy Voice",
  subtitle: "External voice client for Iris (PAP 1.0)",
  settings: "Settings",
  signOut: "Sign out",
  newConversation: "New conversation",
  authTitle: "Connect as an external Poppy client",
  authDescription:
    "This voicebot uses Iris's /api/v1 API with device sessions (Bearer + rotating refresh) and one-time Company sign-in links.",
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
  missingElevenLabsKey:
    "Add your ElevenLabs API key in Settings (or ELEVENLABS_API_KEY in .env.local.local) to enable STT/TTS voice.",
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
    "Press “Start continuous conversation” or type below. Try saying: “Connect to Harborline Bank and check my balance.”",
  roleUser: "You",
  roleAgent: "Iris",
  roleCompany: "Company",
  companyWordsLabel: "Company's words",
  approve: "Approve",
  decline: "Decline",
  retry: "Retry",
  markDone: "Confirm done",
  markNotDone: "Not done",
  voiceApprovalHint: "You can also answer by voice: “Yes, approve it” or “No”.",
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
    "Key configured on server (.env.local.local). You can override it here if needed.",
  voiceLabel: "Iris voice",
  loadVoices: "Load voices",
  ttsModelLabel: "TTS model",
  sectionModel: "Conversation Model (LLM)",
  providerLabel: "Provider",
  modelNameLabel: "Model (optional)",
  modelApiKeyLabel: "Model API key",
  rememberKeysLabel: "Remember keys in this browser (localStorage)",
  sectionVad: "Voice Activity Detection (VAD)",
  vadSensitivityLabel: "Microphone sensitivity",
  saveSettings: "Save & apply",
};

const ca: Copy = {
  ...es,
  subtitle: "Client extern de veu per a Iris (PAP 1.0)",
  settings: "Ajustos",
  signOut: "Tancar sessió",
  newConversation: "Nova conversa",
  authTitle: "Connecta com a client extern de Poppy",
  authDescription:
    "Aquest voicebot usa l'API /api/v1 d'Iris amb sessions de dispositiu (Bearer + refresh rotatori) i enllaços d'inici de sessió d'un sol ús.",
  targetServer: "Servidor de Poppy",
  createPasskey: "Crear compte amb Passkey",
  signInPasskey: "Iniciar sessió amb Passkey",
  startContinuous: "Iniciar conversa contínua",
  stopContinuous: "Pausar veu",
  muteMic: "Silenciar micro",
  unmuteMic: "Activar micro",
  interruptSpeech: "Interrompre",
  stateIdle: "En pausa",
  stateListening: "Escoltant… parla quan vulguis",
  stateCapturing: "Captant la teva veu…",
  stateTranscribing: "Transcrivint amb ElevenLabs…",
  stateThinking: "L'Iris està consultant…",
  stateSpeaking: "L'Iris està parlant (pots interrompre)",
  stateMuted: "Micròfon silenciat",
  companiesTitle: "Empreses",
  approve: "Aprovar",
  decline: "Rebutjar",
  send: "Enviar",
  settingsTitle: "Configuració",
  close: "Tancar",
  saveSettings: "Desar i aplicar",
};

const fr: Copy = {
  ...en,
  subtitle: "Client vocal externe pour Iris (PAP 1.0)",
  settings: "Paramètres",
  signOut: "Déconnexion",
  newConversation: "Nouvelle conversation",
  authTitle: "Connexion en tant que client externe Poppy",
  authDescription:
    "Ce voicebot utilise l'API /api/v1 d'Iris avec des sessions d'appareil (Bearer + refresh rotatif) et des liens de connexion à usage unique.",
  targetServer: "Serveur Poppy",
  createPasskey: "Créer un compte avec Passkey",
  signInPasskey: "Se connecter avec Passkey",
  startContinuous: "Démarrer la conversation continue",
  stopContinuous: "Mettre la voix en pause",
  muteMic: "Couper le micro",
  unmuteMic: "Activer le micro",
  interruptSpeech: "Interrompre",
  stateIdle: "En pause",
  stateListening: "À l'écoute… parlez quand vous voulez",
  stateCapturing: "Capture de votre voix…",
  stateTranscribing: "Transcription avec ElevenLabs…",
  stateThinking: "Iris vérifie…",
  stateSpeaking: "Iris parle (vous pouvez interrompre)",
  stateMuted: "Microphone coupé",
  companiesTitle: "Entreprises",
  approve: "Approuver",
  decline: "Refuser",
  send: "Envoyer",
  settingsTitle: "Paramètres",
  close: "Fermer",
  saveSettings: "Enregistrer",
};

export const COPY: Record<Language, Copy> = { es, en, ca, fr };
