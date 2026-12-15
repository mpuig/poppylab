import type { Language } from "./language";
import type { Routed } from "./routing";

type TaskControlReply = Extract<
  Routed,
  { taskControl: unknown }
>["taskControl"];

const replies: Record<"en" | "es", Record<TaskControlReply, string>> = {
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
  },
};

export const taskControlReply = (
  language: Language,
  control: TaskControlReply,
) => replies[language === "es" ? "es" : "en"][control];
