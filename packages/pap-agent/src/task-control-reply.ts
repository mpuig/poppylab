import type { Language } from "./language";
import type { Routed } from "./routing";

type TaskControlReply = Extract<
  Routed,
  { taskControl: unknown }
>["taskControl"];

const replies: Record<
  Language,
  Record<TaskControlReply | "clarify", string>
> = {
  en: {
    completed:
      "I’ve marked this topic as finished. No company action or approval has changed.",
    suspended:
      "I’ve paused this topic. No company action or approval has changed.",
    cancelled:
      "I’ve dropped the current topic. This doesn’t cancel any company action or change any pending approval.",
    resumed:
      "We’re back to that topic. What would you like to do next? I haven’t sent anything to a company or changed any approval.",
    noActive:
      "There’s no active topic to drop. No company action or pending approval has changed.",
    needRequest:
      "Please tell me what you’d like to do next. I won’t pick up the topic you dropped without a new request.",
    noMatch:
      "I couldn’t identify one topic to resume. Please tell me what you’d like to pick up again.",
    clarify:
      "Which topic would you like to pause or resume? I haven’t changed anything.",
  },
  es: {
    completed:
      "He dado por terminado este tema. No se ha modificado ninguna acción ni aprobación.",
    suspended:
      "He puesto en pausa este tema. No se ha modificado ninguna acción ni aprobación.",
    cancelled:
      "He dejado de lado el tema actual. Esto no cancela ninguna acción de una empresa ni modifica ninguna aprobación pendiente.",
    resumed:
      "Volvemos a ese tema. ¿Qué te gustaría hacer ahora? No he enviado nada a ninguna empresa ni he modificado ninguna aprobación.",
    noActive:
      "No hay ningún tema activo que dejar de lado. No se ha modificado ninguna acción de una empresa ni ninguna aprobación pendiente.",
    needRequest:
      "Dime qué te gustaría hacer ahora. No retomaré el tema que dejaste sin una nueva petición.",
    noMatch:
      "No he podido identificar un único tema para retomar. Dime qué te gustaría retomar.",
    clarify: "¿Qué tema quieres poner en pausa o retomar? No he cambiado nada.",
  },
  ca: {
    completed:
      "He donat aquest tema per acabat. No ha canviat cap acció d’empresa ni cap aprovació.",
    suspended:
      "He posat aquest tema en pausa. No ha canviat cap acció d’empresa ni cap aprovació.",
    cancelled:
      "He deixat de banda el tema actual. Això no cancel·la cap acció d’empresa ni canvia cap aprovació pendent.",
    resumed:
      "Tornem a aquest tema. Què vols fer ara? No he enviat res a cap empresa ni he canviat cap aprovació.",
    noActive:
      "No hi ha cap tema actiu per deixar de banda. No ha canviat cap acció d’empresa ni cap aprovació pendent.",
    needRequest:
      "Digues què vols fer ara. No reprendré el tema que has deixat sense una petició nova.",
    noMatch:
      "No he pogut identificar un únic tema. Digues quin tema vols posar en pausa o reprendre.",
    clarify: "Quin tema vols posar en pausa o reprendre? No he canviat res.",
  },
  fr: {
    completed:
      "J’ai marqué ce sujet comme terminé. Aucune action d’entreprise ni aucune approbation n’a changé.",
    suspended:
      "J’ai mis ce sujet en pause. Aucune action d’entreprise ni aucune approbation n’a changé.",
    cancelled:
      "J’ai laissé de côté le sujet en cours. Cela n’annule aucune action d’entreprise et ne modifie aucune approbation en attente.",
    resumed:
      "Revenons à ce sujet. Que souhaitez-vous faire maintenant ? Je n’ai rien envoyé à une entreprise ni modifié d’approbation.",
    noActive:
      "Il n’y a pas de sujet actif à laisser de côté. Aucune action d’entreprise ni aucune approbation en attente n’a changé.",
    needRequest:
      "Dites-moi ce que vous souhaitez faire maintenant. Je ne reprendrai pas le sujet laissé de côté sans nouvelle demande.",
    noMatch:
      "Je n’ai pas pu identifier un seul sujet. Dites-moi quel sujet vous souhaitez mettre en pause ou reprendre.",
    clarify:
      "Quel sujet souhaitez-vous mettre en pause ou reprendre ? Je n’ai rien changé.",
  },
};

export const taskControlReply = (
  language: Language,
  control: TaskControlReply | "clarify",
) => replies[language][control];
